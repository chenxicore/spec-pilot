/**
 * Environment inherited by project validation/runtime commands.
 * Provider processes intentionally keep their configured credentials, but
 * workspace code and validation commands do not need the Bridge's secrets.
 */
const SENSITIVE_ENV = /(?:^|_)(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|PRIVATE[_-]?KEY|AUTH)(?:$|_)/i;
const SENSITIVE_CONNECTION_ENV = /^(?:PG(?:PASSWORD|USER)|(?:DATABASE|POSTGRES|REDIS|MONGO(?:DB)?)[_-]?(?:URL|URI|CONNECTION(?:[_-]?STRING)?))$/i;

function isSensitiveEnvironmentKey(key: string) {
  return SENSITIVE_ENV.test(key) || SENSITIVE_CONNECTION_ENV.test(key);
}

const PROVIDER_ENV_ALLOWLIST = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TMP", "TEMP", "LANG", "TERM", "COLORTERM",
  "CI", "NO_COLOR", "NODE_ENV", "NODE_PATH", "NPM_CONFIG_USERCONFIG", "NPM_CONFIG_PREFIX", "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "SSH_AUTH_SOCK", "SSL_CERT_FILE", "SSL_CERT_DIR"
]);

export function isolatedProjectEnvironment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (isSensitiveEnvironmentKey(key)) continue;
    if (value !== undefined) environment[key] = value;
  }
  environment.CI = "1";
  environment.NO_COLOR = "1";
  return environment;
}

/**
 * Provider and MCP children need a usable runtime, but should not inherit the
 * Bridge's complete environment. Explicit values are the only supported way
 * to pass a provider or server credential into a child process.
 */
export function isolatedProviderEnvironment(base: NodeJS.ProcessEnv = process.env, explicit: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || isSensitiveEnvironmentKey(key)) continue;
    const name = process.platform === 'win32' ? key.toUpperCase() : key;
    if (PROVIDER_ENV_ALLOWLIST.has(name) || name.startsWith("LC_") ||
        (process.platform === 'win32' && /^(SYSTEMROOT|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMFILES|COMSPEC|PATHEXT|WINDIR)$/.test(name)))
      environment[name] = value;
  }
  for (const [key, value] of Object.entries(explicit)) if (value !== undefined) environment[key] = value;
  if (process.platform === 'win32') {
    environment.HOME ||= environment.USERPROFILE;
    environment.NoDefaultCurrentDirectoryInExePath = '1';
  }
  environment.CI ||= "1";
  environment.NO_COLOR ||= "1";
  return environment;
}
