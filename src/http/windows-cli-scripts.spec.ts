import { spawnSync } from 'child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';

const REPO_ROOT = resolve(__dirname, '..', '..');
const START_BAT = join(REPO_ROOT, 'Start.bat');
const CHECK_NODE_BAT = join(REPO_ROOT, 'scripts', 'check-node.bat');
const INSTALL_SERVICE_BAT = join(REPO_ROOT, 'scripts', 'install-service.bat');
const INSTALL_SERVICE_SH = join(REPO_ROOT, 'scripts', 'install-service.sh');
const LOAD_BIND_PORT_BAT = join(REPO_ROOT, 'scripts', 'load-bind-port.bat');
const PANEL_STATUS_BAT = join(REPO_ROOT, 'scripts', 'panel-status.bat');
const RUN_PROD_BAT = join(REPO_ROOT, 'scripts', 'run-prod-service.bat');
const RUN_PROD_SH = join(REPO_ROOT, 'scripts', 'run-prod-service.sh');
const SHOW_LOGS_BAT = join(REPO_ROOT, 'scripts', 'show-logs.bat');
const STOP_PANEL_BAT = join(REPO_ROOT, 'scripts', 'stop-panel.bat');
const UPDATE_BAT = join(REPO_ROOT, 'scripts', 'update-panel.bat');
const PACK_RELEASE_MJS = join(REPO_ROOT, 'scripts', 'pack-release.mjs');
const MANAGE_CADDY_PS1 = join(REPO_ROOT, 'scripts', 'manage-caddy.ps1');
const MANAGE_CADDY_SH = join(REPO_ROOT, 'scripts', 'manage-caddy.sh');
const SET_ENV_MJS = join(REPO_ROOT, 'scripts', 'set-env.mjs');
const NOTICES_TXT = join(REPO_ROOT, 'THIRD_PARTY_NOTICES.txt');

function writeFileEnsureDir(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

describe('Windows CLI scripts & Node.js version check', () => {
  it('all modified Windows .bat scripts use CRLF line endings', () => {
    for (const batPath of [
      START_BAT,
      CHECK_NODE_BAT,
      INSTALL_SERVICE_BAT,
      LOAD_BIND_PORT_BAT,
      PANEL_STATUS_BAT,
      RUN_PROD_BAT,
      SHOW_LOGS_BAT,
      STOP_PANEL_BAT,
      UPDATE_BAT,
    ]) {
      const raw = readFileSync(batPath, 'utf8');
      expect(raw).toContain('\r\n');
      expect(raw.replace(/\r\n/g, '')).not.toContain('\n');
    }
  });

  it('bundles portable runtime/node.exe on Windows and pins winget fallback to OpenJS.NodeJS.24', () => {
    const packScript = readFileSync(PACK_RELEASE_MJS, 'utf8');
    expect(packScript).toContain('copyPortableNodeForWindows');
    expect(packScript).toContain("join(destNest, 'runtime')");
    expect(packScript).toContain("join(runtimeDir, 'node.exe')");

    const notices = readFileSync(NOTICES_TXT, 'utf8');
    expect(notices).toContain('Node.js');
    expect(notices).toContain('Bundled in Windows releases only.');

    const caddyPs1 = readFileSync(MANAGE_CADDY_PS1, 'utf8');
    expect(caddyPs1).toContain('Resolve-NodeExe');
    expect(caddyPs1).toContain('runtime\\node.exe');

    for (const scriptPath of [START_BAT, CHECK_NODE_BAT, INSTALL_SERVICE_BAT]) {
      const content = readFileSync(scriptPath, 'utf8');
      expect(content).not.toContain('OpenJS.NodeJS.LTS');
      expect(content).toContain('runtime\\node.exe');
    }
  });

  describe('scripts/set-env.mjs', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = mkdtempSync(join(tmpdir(), 'fcc-set-env-'));
    });

    afterEach(() => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    it('updates HOST, PORT, and derives PUBLIC_HOST / PUBLIC_PORT from --public-url while preserving comments', () => {
      const envFile = join(tempDir, '.env');
      writeFileSync(
        envFile,
        [
          '# Header comment',
          'HOST=0.0.0.0',
          'PORT=8080',
          '# PUBLIC_HOST=',
          '# PUBLIC_PORT=',
          'API_TOKEN=keep-secret',
          '',
        ].join('\n'),
        'utf8',
      );

      const res = spawnSync(
        process.execPath,
        [
          SET_ENV_MJS,
          '--file',
          envFile,
          '--host',
          '127.0.0.1',
          '--port',
          '9090',
          '--public-url',
          'https://factorio.example.com',
        ],
        { encoding: 'utf8' },
      );

      expect(res.status).toBe(0);
      const updated = readFileSync(envFile, 'utf8');
      expect(updated).toContain('# Header comment');
      expect(updated).toContain('HOST=127.0.0.1');
      expect(updated).toContain('PORT=9090');
      expect(updated).toContain('PUBLIC_URL=https://factorio.example.com');
      expect(updated).toContain('PUBLIC_HOST=factorio.example.com');
      expect(updated).toContain('PUBLIC_PORT=443');
      expect(updated).toContain('API_TOKEN=keep-secret');
    });

    it('supports explicit port in --public-url and overrides via --public-host / --public-port', () => {
      const envFile = join(tempDir, '.env');

      const res = spawnSync(
        process.execPath,
        [
          SET_ENV_MJS,
          '--file',
          envFile,
          '--public-url',
          'http://panel.local:8443/sub',
          '--public-port',
          '9443',
        ],
        { encoding: 'utf8' },
      );

      expect(res.status).toBe(0);
      const updated = readFileSync(envFile, 'utf8');
      expect(updated).toContain('PUBLIC_HOST=panel.local');
      expect(updated).toContain('PUBLIC_PORT=9443');
    });

    it('rejects invalid --port and invalid --public-url with non-zero exit code', () => {
      const envFile = join(tempDir, '.env');

      const badPort = spawnSync(
        process.execPath,
        [SET_ENV_MJS, '--file', envFile, '--port', '99999'],
        { encoding: 'utf8' },
      );
      expect(badPort.status).toBe(1);
      expect(badPort.stderr).toContain('Invalid --port');

      const badUrl = spawnSync(
        process.execPath,
        [SET_ENV_MJS, '--file', envFile, '--public-url', 'ftp://bad.host'],
        { encoding: 'utf8' },
      );
      expect(badUrl.status).toBe(1);
      expect(badUrl.stderr).toContain('Invalid --public-url');
      expect(existsSync(envFile)).toBe(false);
    });
  });

  const describeWin = process.platform === 'win32' ? describe : describe.skip;

  describeWin('Windows batch & PowerShell CLI behavior', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = mkdtempSync(join(tmpdir(), 'fcc-win-cli-'));
    });

    afterEach(() => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    function createStubNode(versionString: string): string {
      const stubPath = join(tempDir, `node-${versionString}.cmd`);
      writeFileEnsureDir(stubPath, `@echo off\r\necho ${versionString}\r\n`);
      return stubPath;
    }

    it('check-node.bat accepts Node 24, rejects Node 22, and rejects Node 25 in release mode', () => {
      const node22 = createStubNode('v22.14.0');
      const node24 = createStubNode('v24.3.0');
      const node25 = createStubNode('v25.1.0');

      const res22 = spawnSync('cmd.exe', ['/c', CHECK_NODE_BAT, '--release'], {
        encoding: 'utf8',
        env: { ...process.env, FCC_NODE_EXE: node22 },
        windowsHide: true,
      });
      expect(res22.status).toBe(1);
      expect(res22.stdout).toContain('Unsupported Node.js version v22.14.0');
      expect(res22.stdout).toContain('winget install OpenJS.NodeJS.24');

      const res24 = spawnSync('cmd.exe', ['/c', CHECK_NODE_BAT, '--release'], {
        encoding: 'utf8',
        env: { ...process.env, FCC_NODE_EXE: node24 },
        windowsHide: true,
      });
      expect(res24.status).toBe(0);

      const res25Release = spawnSync(
        'cmd.exe',
        ['/c', CHECK_NODE_BAT, '--release'],
        {
          encoding: 'utf8',
          env: { ...process.env, FCC_NODE_EXE: node25 },
          windowsHide: true,
        },
      );
      expect(res25Release.status).toBe(1);
      expect(res25Release.stdout).toContain(
        'Incompatible Node.js version v25.1.0',
      );
      expect(res25Release.stdout).toContain('better-sqlite3');

      const res25Dev = spawnSync('cmd.exe', ['/c', CHECK_NODE_BAT, '--dev'], {
        encoding: 'utf8',
        env: { ...process.env, FCC_NODE_EXE: node25 },
        windowsHide: true,
      });
      expect(res25Dev.status).toBe(0);
    });

    it('check-node.bat auto-detects release layout when client/dist exists without client/package.json', () => {
      const releaseDir = join(tempDir, 'release-app');
      mkdirSync(join(releaseDir, 'scripts'), { recursive: true });
      copyFileSync(
        CHECK_NODE_BAT,
        join(releaseDir, 'scripts', 'check-node.bat'),
      );
      writeFileEnsureDir(
        join(releaseDir, 'client', 'dist', 'index.html'),
        '<html></html>',
      );

      const node25 = createStubNode('v25.0.0');
      const res = spawnSync(
        'cmd.exe',
        ['/c', join(releaseDir, 'scripts', 'check-node.bat')],
        {
          encoding: 'utf8',
          env: { ...process.env, FCC_NODE_EXE: node25 },
          windowsHide: true,
        },
      );
      expect(res.status).toBe(1);
      expect(res.stdout).toContain('Incompatible Node.js version');
    });

    it('check-node.bat prefers bundled runtime\\node.exe even with --prefer-system and without system PATH node', () => {
      const bundledApp = join(tempDir, 'bundled-app');
      mkdirSync(join(bundledApp, 'scripts'), { recursive: true });
      mkdirSync(join(bundledApp, 'runtime'), { recursive: true });
      copyFileSync(
        CHECK_NODE_BAT,
        join(bundledApp, 'scripts', 'check-node.bat'),
      );
      copyFileSync(process.execPath, join(bundledApp, 'runtime', 'node.exe'));
      writeFileEnsureDir(
        join(bundledApp, 'client', 'dist', 'index.html'),
        '<html></html>',
      );

      const probeBat = join(tempDir, 'probe-bundled.bat');
      writeFileEnsureDir(
        probeBat,
        [
          '@echo off',
          `call "${join(bundledApp, 'scripts', 'check-node.bat')}" --prefer-system`,
          'if errorlevel 1 exit /b 1',
          'echo RESOLVED_NODE=%NODE_EXE%',
          'echo BUNDLED_FLAG=%FCC_BUNDLED_NODE%',
          'exit /b 0',
          '',
        ].join('\r\n'),
      );

      const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
      delete cleanEnv.FCC_NODE_EXE;
      cleanEnv.PATH = `${process.env.SystemRoot || 'C:\\Windows'}\\System32`;

      const res = spawnSync('cmd.exe', ['/c', probeBat], {
        encoding: 'utf8',
        env: cleanEnv,
        windowsHide: true,
      });

      expect(res.status).toBe(0);
      expect(res.stdout).toContain(
        `RESOLVED_NODE=${join(bundledApp, 'runtime', 'node.exe')}`,
      );
      expect(res.stdout).toContain('BUNDLED_FLAG=1');
    });

    it('Start.bat supports --help, subcommand help, rejects unknown commands, and never blocks on pause in CLI mode', () => {
      const helpRes = spawnSync('cmd.exe', ['/c', START_BAT, '--help'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      expect(helpRes.status).toBe(0);
      expect(helpRes.stdout).toContain('install-service');
      expect(helpRes.stdout).toContain('--public-url');
      expect(helpRes.stdout).toContain('--no-caddy');

      const unknownRes = spawnSync(
        'cmd.exe',
        ['/c', START_BAT, 'no-such-cmd'],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      expect(unknownRes.status).toBe(1);
      expect(unknownRes.stdout).toContain('Unknown command');

      const node22 = createStubNode('v22.11.0');
      const badNodeRes = spawnSync('cmd.exe', ['/c', START_BAT, 'status'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, FCC_NODE_EXE: node22 },
        windowsHide: true,
      });
      expect(badNodeRes.status).toBe(1);
      expect(badNodeRes.stdout).toContain('Unsupported Node.js version');
    });

    it('install-service.bat supports --help and rejects unknown options non-interactively', () => {
      const helpRes = spawnSync(
        'cmd.exe',
        ['/c', INSTALL_SERVICE_BAT, '--help'],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      expect(helpRes.status).toBe(0);
      expect(helpRes.stdout).toContain('--host');
      expect(helpRes.stdout).toContain('--port');
      expect(helpRes.stdout).toContain('--public-url');
      expect(helpRes.stdout).toContain('--no-caddy');
      expect(helpRes.stdout).toContain('--quiet');

      const badOpt = spawnSync(
        'cmd.exe',
        ['/c', INSTALL_SERVICE_BAT, 'install', '--invalid-flag'],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      expect(badOpt.status).toBe(1);
      expect(badOpt.stdout).toContain('Unknown option');

      const missingVal = spawnSync(
        'cmd.exe',
        ['/c', INSTALL_SERVICE_BAT, 'install', '--port'],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      expect(missingVal.status).toBe(1);
      expect(missingVal.stdout).toContain('Missing value for --port');
    });

    it('manage-caddy.ps1 has valid PowerShell syntax and supports -Action help non-interactively', () => {
      const escapedPath = MANAGE_CADDY_PS1.replace(/'/g, "''");
      const parseRes = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${escapedPath}', [ref]$null, [ref]$errors); if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }`,
        ],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      expect(parseRes.status).toBe(0);

      const helpRes = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          MANAGE_CADDY_PS1,
          '-Action',
          'help',
        ],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      expect(helpRes.status).toBe(0);
      expect(helpRes.stdout).toContain('-Yes');
      expect(helpRes.stdout).toContain('-Force');
      expect(helpRes.stdout).toContain('-Quiet');
      expect(helpRes.stdout).toContain('-NoHttp3');
      expect(helpRes.stdout).toContain('external-proxy');
    });

    it('manage-caddy.ps1 configures external-proxy mode, writes .env, and prints Caddy/Nginx/Traefik snippets', () => {
      const isolatedRoot = join(tempDir, 'fcc-ext-proxy');
      mkdirSync(isolatedRoot, { recursive: true });
      writeFileEnsureDir(join(isolatedRoot, '.env'), 'API_TOKEN=keep-me\r\n');

      const res = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          MANAGE_CADDY_PS1,
          '-Action',
          'external-proxy',
          '-Domain',
          'https://factorio.example.com',
          '-Port',
          '8088',
          '-ProxyType',
          'all',
          '-Yes',
        ],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, FCC_ROOT_DIR: isolatedRoot },
          windowsHide: true,
        },
      );

      expect(res.status).toBe(0);
      expect(res.stdout).toContain('--- Caddy (Caddyfile) ---');
      expect(res.stdout).toContain('flush_interval -1');
      expect(res.stdout).toContain('header_up X-Real-IP {remote_host}');
      expect(res.stdout).toContain('--- Nginx ---');
      expect(res.stdout).toContain('proxy_set_header Upgrade');
      expect(res.stdout).toContain('--- Traefik (dynamic YAML) ---');
      expect(res.stdout).toContain('127.0.0.1:8088');
      expect(res.stdout).toContain('UDP 34197');

      const envContent = readFileSync(join(isolatedRoot, '.env'), 'utf8');
      expect(envContent).toContain('API_TOKEN=keep-me');
      expect(envContent).toContain('HOST=127.0.0.1');
      expect(envContent).toContain('PORT=8088');
      expect(envContent).toContain('PUBLIC_URL=https://factorio.example.com');
      expect(envContent).toContain('PUBLIC_HOST=factorio.example.com');
      expect(envContent).toContain('PUBLIC_PORT=443');
    });

    it('manage-caddy.ps1 guards managed Caddy PID in Test-Ports80And443 and removes firewall rules on disable', () => {
      const content = readFileSync(MANAGE_CADDY_PS1, 'utf8');
      expect(content).toContain('Test-IsManagedCaddyProcess');
      expect(content).toContain('Remove-FirewallPorts');
      expect(content).toContain('AppRotateOnline 1');
      expect(content).not.toContain("if ($procName -ieq 'caddy') { continue }");
    });

    it('service installation and runner scripts enforce NODE_ENV=production and NSSM online log rotation', () => {
      const winInstall = readFileSync(INSTALL_SERVICE_BAT, 'utf8');
      expect(winInstall).toContain('NODE_ENV=production');
      expect(winInstall).toContain('AppRotateOnline 1');

      const winRun = readFileSync(RUN_PROD_BAT, 'utf8');
      expect(winRun).toContain('NODE_ENV=production');

      const linuxInstall = readFileSync(INSTALL_SERVICE_SH, 'utf8');
      expect(linuxInstall).not.toContain('\r');
      expect(linuxInstall).toContain('Environment=NODE_ENV=production');

      const linuxRun = readFileSync(RUN_PROD_SH, 'utf8');
      expect(linuxRun).not.toContain('\r');
      expect(linuxRun).toContain('NODE_ENV="${NODE_ENV:-production}"');
    });

    it('manage-caddy.sh uses LF endings, implements external-proxy mode, and passes bash -n when available', () => {
      const content = readFileSync(MANAGE_CADDY_SH, 'utf8');
      expect(content).not.toContain('\r');
      expect(content).toContain('setup_external_proxy');
      expect(content).toContain('flush_interval -1');
      expect(content).toContain('UDP 34197');

      const bashCandidates =
        process.platform === 'win32'
          ? ['C:\\Program Files\\Git\\bin\\bash.exe', 'bash']
          : ['bash'];
      for (const candidate of bashCandidates) {
        const check = spawnSync(candidate, ['-n', MANAGE_CADDY_SH], {
          encoding: 'utf8',
          stdio: 'pipe',
        });
        if (check.error) continue;
        const combined = `${check.stdout || ''}\n${check.stderr || ''}`;
        if (process.platform === 'win32' && /WSL|execvpe/i.test(combined)) {
          continue;
        }
        expect(check.status).toBe(0);
        break;
      }
    });
  });
});
