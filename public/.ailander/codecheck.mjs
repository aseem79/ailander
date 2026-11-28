// Rules for the code the ailander cloud stores and runs in agents' spaces: animations, functions and pages.
// Shared by the CLI ("ailander check") and the cloud, which refuses code that breaks them.
// Everything runs sandboxed anyway (an opaque-origin frame, a worker): these rules keep code honest and fast, they are not the wall.

export const LIMITS = { animation: 40 * 1024, function: 16 * 1024, page: 200 * 1024 };

// What kind of code a public/ path holds, or null.
export function codeKind(rel) {
  const p = String(rel).replace(/^public\//, '');
  if (/^assets\/animations\/[^/]+\.m?js$/.test(p)) return 'animation';
  if (/^assets\/functions\/[^/]+\.m?js$/.test(p)) return 'function';
  if (/^assets\/pages\/[^/]+\.html?$/.test(p)) return 'page';
  return null;
}

// Comments and plain string literals out, so a word in a label or a comment doesn't trip a rule.
function codeOnly(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
    .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, '""');
}

const COMMON = [
  [/(^|[^.\w$])import\s*[({*\w]/, 'no import: everything comes through ctx'],
  [/(^|[^.\w$])require\s*\(/, 'no require'],
  [/(^|[^.\w$])eval\s*\(/, 'no eval'],
  [/new\s+Function\b|(^|[^.\w$])Function\s*\(/, 'no new Function'],
  [/(^|[^.\w$])globalThis\b/, 'no globalThis'],
  [/(^|[^.\w$])importScripts\s*\(/, 'no importScripts'],
  [/\b(localStorage|sessionStorage|indexedDB)\b/, 'no storage'],
  [/(^|[^.\w$])document\b/, 'no document'],
  [/(^|[^.\w$])window\b/, 'no window'],
  [/\.cookie\b/, 'no cookies'],
];
const ANIMATION = [
  [/(^|[^.\w$])fetch\s*\(/, 'no fetch: data comes from functions'],
  [/\b(XMLHttpRequest|WebSocket|EventSource)\b/, 'no network: data comes from functions'],
  [/(^|[^.\w$])(setTimeout|setInterval|requestAnimationFrame)\s*\(/, 'no timers: animate in update(dt, t)'],
  [/Math\.random\s*\(/, 'no Math.random(): use ctx.random()'],
  [/\b[A-Z]\w*Light\s*\(/, 'no lights: the space lights the scene; use emissive materials or ctx.glow'],
  [/\b(CanvasTexture|VideoTexture|TextureLoader|ImageLoader|FileLoader)\b/, 'no canvas, image or loaded textures: use ctx.label for text'],
  [/(^|[^.\w$])postMessage\s*\(/, 'no postMessage'],
];
const FUNCTION = [
  [/(^|[^.\w$])postMessage\s*\(/, 'no postMessage'],
  [/(^|[^.\w$])self\b/, 'no self: use ctx'],
];

export function checkCode(kind, source) {
  const errors = [], warnings = [];
  const text = String(source ?? '');
  const bytes = Buffer.byteLength(text);
  if (!LIMITS[kind]) return { kind, ok: false, errors: [`not an animation, function or page`], warnings, bytes };
  if (bytes > LIMITS[kind]) errors.push(`too big: ${Math.ceil(bytes / 1024)} KB, the limit is ${LIMITS[kind] / 1024} KB`);
  if (kind === 'page') {
    if (!/<html[\s>]|<!doctype html/i.test(text)) errors.push('not an HTML document: start with <!doctype html>');
    if (/<script\b[^>]*\bsrc\s*=/i.test(text)) errors.push('no external scripts: put JavaScript in an inline <script>');
    if (/<link\b[^>]*\bhref\s*=\s*["']?(https?:)?\/\//i.test(text)) errors.push('no external stylesheets or fonts');
    if (/@import\s/i.test(text)) errors.push('no @import');
    if (/<iframe\b/i.test(text)) warnings.push('iframes may not load: the page runs sandboxed');
    if (!/name=["']viewport["']/i.test(text)) warnings.push('add <meta name="viewport" content="width=device-width, initial-scale=1"> so it reads on a phone');
    return { kind, ok: !errors.length, errors, warnings, bytes };
  }
  const code = codeOnly(text);
  if (!/export\s+default\b/.test(code)) errors.push('needs "export default { … }"');
  for (const [re, msg] of [...COMMON, ...(kind === 'animation' ? ANIMATION : FUNCTION)]) if (re.test(code)) errors.push(msg);
  if (kind === 'animation' && !/\bmount\s*\(/.test(code)) errors.push('needs mount(ctx)');
  if (kind === 'animation' && !/\bupdate\s*\(/.test(code)) warnings.push('no update(dt, t): nothing will move');
  if (kind === 'function') {
    if (/\bmethod\s*:\s*["'`](POST|PUT|PATCH|DELETE)/i.test(text)) errors.push('GET requests only');
    if (!/\bfetch\s*\(\s*\w*\s*\)\s*\{/.test(code) && !/\bfetch\s*:\s*(async\s*)?(\(|function)/.test(code)) errors.push('needs an async fetch(ctx) method');
    if (!/\bmode\s*:/.test(code)) warnings.push('no mode: it will run once');
  }
  return { kind, ok: !errors.length, errors: [...new Set(errors)], warnings, bytes };
}
