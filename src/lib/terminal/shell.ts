/**
 * Shell core: environment, lookups, globbing, pipelines, redirection,
 * history and completion. No DOM and no xterm — the UI talks to it through
 * `exec()` and the effect union, which keeps the whole thing testable.
 */

import { parseCommandList, parseFlags, ParseError, FlagError, type FlagSpec, type ParsedLine } from './args';
import { FileSystem, normalize, dirname, basename } from './fs';
import { fg } from './format';
import { THEME_NAMES } from './theme';

export type Env = Record<string, string>;

export type Ctx = {
  argv: string[];
  stdin: string;
  /** True when a previous pipeline stage fed this command, even if it wrote nothing. */
  piped?: boolean;
  fs: FileSystem;
  env: Env;
  cwd: string;
  tty: boolean;
  /** The running shell — commands use it for lookups, history and effects. */
  shell: Shell;
};

export type Effect =
  | { type: 'clear' }
  | { type: 'navigate'; url: string }
  | { type: 'edit'; path: string; editor: 'vim' | 'nano' }
  | { type: 'reset' }
  | { type: 'theme'; config: string }
  | { type: 'hints'; visible: boolean }
  | { type: 'play'; game: 'doom' | 'matrix' | 'donut'; mode?: 'raycast' }
  | { type: 'exit' }
  | { type: 'title'; value: string };

export type CmdResult = {
  out?: string;
  err?: string;
  code?: number;
  cwd?: string;
  effect?: Effect;
};

export type Command = {
  name: string;
  summary: string;
  usage: string;
  /** Long description shown by `man`. */
  man?: string[];
  flags?: FlagSpec;
  run(ctx: Ctx): CmdResult;
};

export type ExecStep = {
  out: string;
  err: string;
  effects: Effect[];
};

export type ExecResult = {
  out: string;
  err: string;
  code: number;
  cwd: string;
  effects: Effect[];
  steps: ExecStep[];
};

const HISTORY_KEY = 'dotfile.history.v1';
const MAX_HISTORY = 200;

export class Shell {
  readonly fs: FileSystem;
  readonly startedAt = Date.now();
  env: Env;
  cwd: string;
  history: string[] = [];
  private commands: Map<string, Command>;
  private storage: Storage | null;

  constructor(opts: {
    fs: FileSystem;
    commands: Command[];
    env?: Env;
    cwd?: string;
    storage?: Storage | null;
  }) {
    this.fs = opts.fs;
    this.commands = new Map(opts.commands.map((command) => [command.name, command]));
    this.env = {
      HOME: '/home/dandrok',
      USER: 'dandrok',
      SHELL: '/bin/zsh',
      TERM: 'xterm-256color',
      PWD: opts.cwd ?? '/home/dandrok',
      ...opts.env,
    };
    this.cwd = opts.cwd ?? '/home/dandrok';
    this.storage = opts.storage ?? null;
    this.loadHistory();
  }

  /** Closest command name, for a typo hint. Null when nothing is close. */
  suggest(name: string): string | null {
    if (name.length < 2) return null;
    const scored = [...this.commands.keys()]
      .map((candidate) => ({
        candidate,
        distance: editDistance(name, candidate),
        // ties go to the same initial letter, then to the closest length
        initial: candidate[0] === name[0] ? 0 : 1,
        lengthGap: Math.abs(candidate.length - name.length),
      }))
      .sort((a, b) => a.distance - b.distance || a.initial - b.initial || a.lengthGap - b.lengthGap);
    const best = scored[0];
    if (!best) return null;
    const limit = name.length <= 2 ? 1 : Math.max(2, Math.floor(name.length / 3));
    return best.distance <= limit ? best.candidate : null;
  }

  command(name: string): Command | undefined {
    return this.commands.get(name);
  }

  allCommands(): Command[] {
    return [...this.commands.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** `~` and `$VAR` / `${VAR}` expansion, then path normalisation. */
  expand(token: string): string {
    let text = token;
    if (text === '~' || text.startsWith('~/')) text = this.env.HOME + text.slice(1);
    text = text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_m, braced: string, bare: string) => this.env[braced ?? bare] ?? '');
    return text;
  }

  resolvePath(token: string): string {
    return normalize(this.expand(token), this.cwd);
  }

  /** Bash-ish globbing: `*` and `?` in the last path segment only. */
  glob(token: string): string[] {
    const expanded = this.expand(token);
    if (!/[*?]/.test(expanded)) return [expanded];
    const dir = expanded.includes('/') ? expanded.slice(0, expanded.lastIndexOf('/')) || '/' : '.';
    const pattern = expanded.slice(expanded.lastIndexOf('/') + 1);
    const base = normalize(dir, this.cwd);
    const regex = new RegExp(
      '^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$',
    );
    const matches = this.fs
      .list(base)
      .filter((entry) => regex.test(entry.name))
      .map((entry) => (expanded.includes('/') ? `${dir}/${entry.name}` : entry.name));
    return matches.length ? matches : [expanded];
  }

  promptPath(): string {
    const home = this.env.HOME;
    return this.cwd === home ? '~' : this.cwd.startsWith(`${home}/`) ? `~${this.cwd.slice(home.length)}` : this.cwd;
  }

  prompt(): string {
    const template = this.env.PROMPT || '{user}@{host}:{path}$ ';
    return template
      .replace('{user}', this.env.USER)
      .replace('{host}', this.env.HOST ?? 'dotfile')
      .replace('{path}', this.promptPath());
  }

  /** Why a redirection target cannot be written, if it cannot. */
  private redirectProblem(
    segment: { stdout?: { path: string } | null } | undefined,
    path: string | null,
  ): string | null {
    if (!segment?.stdout || !path) return null;
    if (this.fs.isDir(path)) return `bash: ${segment.stdout.path}: Is a directory`;
    if (!this.fs.isDir(dirname(path))) return `bash: ${segment.stdout.path}: No such file or directory`;
    return null;
  }

  exec(line: string): ExecResult {
    const result: ExecResult = { out: '', err: '', code: 0, cwd: this.cwd, effects: [], steps: [] };
    const trimmed = line.trim();
    if (!trimmed) return result;

    let groups;
    try {
      groups = parseCommandList(trimmed);
    } catch (error) {
      if (error instanceof ParseError) {
        return { ...result, err: `bash: ${error.message}`, code: 2 };
      }
      throw error;
    }

    this.remember(trimmed);
    for (const group of groups) {
      if (group.op === '&&' && result.code !== 0) continue;
      if (group.op === '||' && result.code === 0) continue;
      const step: ExecStep = { out: '', err: '', effects: [] };
      this.execPipeline(group.pipeline, result, step);
      result.steps.push(step);
      if (step.effects.some((effect) => effect.type === 'exit')) break;
    }
    return result;
  }

  private execPipeline(parsed: ParsedLine, result: ExecResult, step: ExecStep): void {
    let stdin = '';
    for (let index = 0; index < parsed.segments.length; index++) {
      const segment = parsed.segments[index];
      const isLast = index === parsed.segments.length - 1;
      // resolve the target before the command runs: `cd` moves this.cwd, and the
      // redirect must land where the line was typed, not where the command left us
      const redirectPath = segment.stdout ? this.resolvePath(segment.stdout.path) : null;
      // a redirect that cannot be written must stop the command before it runs,
      // or `rm note > /` deletes the file and only then reports the failure
      const blocked = this.redirectProblem(segment, redirectPath);
      if (blocked) {
        result.err += (result.err ? '\n' : '') + blocked;
        step.err += (step.err ? '\n' : '') + blocked;
        // The stage never runs, so nothing flows downstream — but the rest of
        // the pipeline still does, and the last stage decides the status, like
        // a real shell (`echo hi > /nope/x | cat` still runs `cat`).
        result.code = 1;
        stdin = '';
        continue;
      }
      const outcome = this.runSegment(
        segment.argv,
        segment.quoted,
        segment.stdin,
        stdin,
        index > 0 || Boolean(segment.stdin),
      );
      if (outcome.effect) {
        result.effects.push(outcome.effect);
        step.effects.push(outcome.effect);
      }
      if (outcome.cwd && outcome.cwd !== this.cwd) {
        this.env.OLDPWD = this.cwd;
        this.cwd = outcome.cwd;
        this.env.PWD = outcome.cwd;
        result.cwd = outcome.cwd;
      }
      if (outcome.err) {
        result.err += (result.err ? '\n' : '') + outcome.err;
        step.err += (step.err ? '\n' : '') + outcome.err;
      }

      // every stage runs, like a real shell: the status is the last stage's,
      // and output that went to a file is not piped onward
      let stageCode = outcome.code ?? 0;

      if (redirectPath) {
        const written = segment.stdout?.append
          ? this.fs.appendFile(redirectPath, outcome.out ?? '')
          : this.fs.writeFile(redirectPath, outcome.out ?? '');
        if (!written.ok) {
          const msg = written.error ?? 'redirection failed';
          result.err += (result.err ? '\n' : '') + msg;
          step.err += (step.err ? '\n' : '') + msg;
          stageCode = 1;
        }
      } else if (isLast) {
        // a pipeline only prints the last stage, like a real shell
        const text = outcome.out ?? '';
        result.out += text;
        step.out += text;
      }

      result.code = stageCode;
      stdin = segment.stdout ? '' : (outcome.out ?? '');
    }
  }

  private runSegment(
    argv: string[],
    quoted: boolean[],
    stdinPath: string | null,
    stdin: string,
    piped: boolean,
  ): CmdResult {
    if (!argv.length) return { code: 0 };
    const name = argv[0];
    const command = this.commands.get(name);
    if (!command) {
      const hint = this.suggest(name);
      return {
        err: `bash: ${name}: command not found` + (hint ? `\ndid you mean ${fg.green(hint)}?` : ''),
        code: 127,
      };
    }

    if (argv[1] === '--help' || (argv[1] === '-h' && !command.flags?.h)) {
      return { out: this.helpText(command) };
    }

    let input = stdin;
    if (stdinPath) {
      const path = this.resolvePath(stdinPath);
      const content = this.fs.read(path);
      if (content === undefined) return { err: `bash: ${stdinPath}: No such file or directory`, code: 1 };
      input = content;
    }

    const args: string[] = [];
    argv.slice(1).forEach((token, index) => {
      // `find writing -name '*.md'` passes the pattern through untouched
      args.push(...(quoted[index + 1] ? [token] : this.glob(token)));
    });

    try {
      return command.run({ argv: args, stdin: input, piped, fs: this.fs, env: this.env, cwd: this.cwd, tty: true, shell: this });
    } catch (error) {
      if (error instanceof FlagError) return { err: `${name}: ${error.message}`, code: 2 };
      return { err: `${name}: ${(error as Error).message}`, code: 1 };
    }
  }

  helpText(command: Command): string {
    const lines = [fg.bright(command.usage), '', command.summary];
    if (command.flags && Object.keys(command.flags).length) {
      lines.push('', fg.dim('options:'));
      for (const [flag, kind] of Object.entries(command.flags)) {
        const label = flag.length === 1 ? `-${flag}` : `--${flag}`;
        lines.push(`  ${fg.green(label)}${kind === 'value' ? ' <value>' : ''}`);
      }
    }
    lines.push('', fg.dim(`run 'man ${command.name}' for the long version`));
    return lines.join('\n') + '\n';
  }

  /** Parsed flags helper so each command stays a few lines long. */
  parse(argv: string[], spec: FlagSpec, defaults: Record<string, string> = {}) {
    return parseFlags(argv, spec, defaults);
  }

  remember(line: string): void {
    if (!line.trim()) return;
    if (this.history[this.history.length - 1] !== line) this.history.push(line);
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.persistHistory();
  }

  private loadHistory(): void {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(HISTORY_KEY);
      if (raw) this.history = (JSON.parse(raw) as string[]).slice(-MAX_HISTORY);
    } catch {
      this.history = [];
    }
  }

  private persistHistory(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(HISTORY_KEY, JSON.stringify(this.history.slice(-MAX_HISTORY)));
    } catch {
      // ignore quota errors — history is a nicety
    }
  }

  /** Tab completion: context-aware for commands, subcommands, slugs, and paths. */
  complete(input: string): string[] {
    const tail = sliceActiveSegment(input);
    const trimmedEnd = tail.match(/(\S*)$/)?.[1] ?? '';
    const beforeToken = tail.slice(0, tail.length - trimmedEnd.length);
    const words = beforeToken.trim().split(/\s+/).filter(Boolean);

    if (words.length === 0) {
      return this.allCommands()
        .map((command) => command.name)
        .filter((name) => name.startsWith(trimmedEnd));
    }

    const command = words[0];
    if (words.length === 1 && (command === 'help' || command === 'man' || command === 'which')) {
      return this.allCommands()
        .map((c) => c.name)
        .filter((name) => name.startsWith(trimmedEnd));
    }
    if (words.length === 1 && command === 'theme') {
      return [...THEME_NAMES, 'set', 'next', 'reset'].filter((item) => item.startsWith(trimmedEnd)).sort();
    }
    if (words.length === 1 && command === 'hints') {
      return ['off', 'on'].filter((item) => item.startsWith(trimmedEnd));
    }
    if (command === 'open' && !trimmedEnd.includes('/')) {
      const writingDir = `${this.env.HOME}/writing`;
      const slugs = this.fs
        .list(writingDir)
        .filter((entry) => entry.node.type === 'file' && /\.mdx?$/.test(entry.name))
        .map((entry) => entry.name.replace(/\.mdx?$/, ''))
        .filter((slug) => slug.startsWith(trimmedEnd));
      const paths = this.completePath(trimmedEnd);
      return [...new Set([...slugs, ...paths])].sort();
    }

    return this.completePath(trimmedEnd);
  }

  private completePath(token: string): string[] {
    const slash = token.lastIndexOf('/');
    const dirToken = slash >= 0 ? token.slice(0, slash + 1) : '';
    const fragment = slash >= 0 ? token.slice(slash + 1) : token;
    const dir = this.resolvePath(dirToken || '.');
    return this.fs
      .list(dir)
      .filter((entry) => entry.name.startsWith(fragment))
      .map((entry) => dirToken + entry.name + (entry.node.type === 'dir' ? '/' : ''));
  }

  /** Filesystem location for an editor effect. */
  openEditorPath(token: string): { path: string; error?: string } {
    const path = this.resolvePath(token);
    const node = this.fs.get(path);
    if (!node) return { path, error: `No such file or directory: ${token}` };
    if (node.type === 'dir') return { path, error: `Is a directory: ${token}` };
    return { path };
  }

  parentDir(path: string): string {
    return dirname(path);
  }

  name(path: string): string {
    return basename(path);
  }
}

/** Slice the portion of `input` after the last unquoted `;`, `&&`, `||`, or `|`. */
export function sliceActiveSegment(input: string): string {
  let quote: '"' | "'" | null = null;
  let lastBreak = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < input.length) i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      i++;
      continue;
    }
    if (ch === ';' || ch === '|') {
      lastBreak = i + 1;
    } else if (ch === '&' && input[i + 1] === '&') {
      lastBreak = i + 2;
      i++;
    }
  }
  return input.slice(lastBreak);
}

/**
 * Length of the active token suffix inside `after` (immediately following the
 * caret), respecting quotes, escapes, and shell command/redirect operators.
 */
export function tokenSuffixLength(before: string, after: string): number {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  const active = sliceActiveSegment(before);
  for (let i = 0; i < active.length; i++) {
    const ch = active[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"') escaped = true;
      continue;
    }
    if (ch === '\\') escaped = true;
    else if (ch === '"' || ch === "'") quote = ch;
  }

  let i = 0;
  while (i < after.length) {
    const ch = after[i];
    if (escaped) {
      escaped = false;
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"') escaped = true;
      i++;
      continue;
    }
    if (/\s/.test(ch) || ch === ';' || ch === '|' || ch === '&' || ch === '>' || ch === '<') {
      break;
    }
    if (ch === '\\') {
      escaped = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    }
    i++;
  }
  return i;
}

/** Longest shared prefix across completion candidates. */
export function longestCommonPrefix(values: string[]): string {
  if (values.length === 0) return '';
  let prefix = values[0];
  for (let i = 1; i < values.length; i++) {
    const item = values[i];
    let j = 0;
    while (j < prefix.length && j < item.length && prefix[j] === item[j]) j++;
    prefix = prefix.slice(0, j);
    if (!prefix) break;
  }
  return prefix;
}

/**
 * Optimal-string-alignment distance: insert, delete, substitute, and swap of
 * two adjacent characters ("gerp" -> "grep" is one edit, not two).
 */
export function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const matrix: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        matrix[i][j] = Math.min(matrix[i][j], matrix[i - 2][j - 2] + 1);
      }
    }
  }
  return matrix[rows - 1][cols - 1];
}
