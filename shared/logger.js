// Tiny leveled logger. Set LOG_LEVEL=debug|info|warn|error (default: info).
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const current = LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;

function fmt(meta) {
  if (meta === undefined) return '';
  if (meta instanceof Error) return ` ${meta.stack || meta.message}`;
  return typeof meta === 'string' ? ` ${meta}` : ` ${JSON.stringify(meta)}`;
}

function make(scope) {
  const log = (level) => (msg, meta) => {
    if (LEVELS[level] < current) return;
    const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}] ${msg}${fmt(meta)}`;
    (level === 'error' || level === 'warn' ? console.error : console.log)(line);
  };
  return { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error'), child: (s) => make(`${scope}:${s}`) };
}

module.exports = make;
