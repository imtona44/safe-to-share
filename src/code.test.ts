import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rulesFor, scan } from './scan.ts'
import { hide } from './test-helpers.ts'

// Each `letmein!` must be found, and nothing else on the line touched.
const S = 'letmein!'
const code: Record<string, string[]> = {
  'app.py': [`password = "${S}"`, `password: str = '${S}'`, `API_KEY = b"${S}"`, `config["password"] = "${S}"`, `connect(user="app", password="${S}")`, `os.getenv("DB_PASSWORD", "${S}")`, `if password == "${S}":`, `secret = """${S}"""`, `db_pass = '${S}'`],
  'App.java': [`private static final String API_KEY = "${S}";`, `ds.setPassword("${S}");`, `props.put("db.password", "${S}");`, `props.setProperty("api.key", "${S}");`, `if (password.equals("${S}")) {`, `.password("${S}")`],
  'App.kt': [`val password: String? = "${S}"`, `const val API_KEY = "${S}"`],
  'app.ts': [`const password: string = '${S}'`, 'const apiKey = `' + S + '`', `{ password: "${S}", user }`, `process.env.API_KEY || "${S}"`, `config["ApiKey"] ?? '${S}'`, `process.env.TOKEN ?? "x"; const authToken = "${S}"`],
  'main.go': [`password := "${S}"`, `var dbPassword string = "${S}"`, `Password: "${S}",`],
  'lib.rs': [`let password: &str = "${S}";`, `const API_KEY: &'static str = "${S}";`, `let api_key = String::from("${S}");`],
  'App.cs': [`var c = "Server=db;User=sa;Password=${S};Timeout=5";`, `string password = @"${S}";`, `public string Password { get; set; } = "${S}";`],
  'main.c': [`#define DB_PASSWORD "${S}"`, `char password[] = "${S}";`, `const char *api_key = "${S}";`],
  'index.php': [`$password = '${S}';`, `define('DB_PASSWORD', '${S}');`, `'password' => '${S}',`],
  'app.rb': [`ENV["DB_PASS"] ||= "${S}"`, `password: "${S}"`, `:password => '${S}'`, `ENV['API_KEY'] = '${S}'`],
  'App.swift': [`let apiKey: String = "${S}"`],
  'db.sql': [`CREATE USER app IDENTIFIED BY '${S}';`, `ALTER USER app WITH PASSWORD '${S}';`],
  'run.sh': [`export DB_PASS=${S}`, `PGPASSWORD="${S}" psql`],
  'run.ps1': [`$env:API_KEY = "${S}"`, `$password = '${S}'`],
  Dockerfile: [`ENV DB_PASSWORD=${S}`, `ENV DB_PASSWORD ${S}`],
  'web.config': [`<add key="ApiKey" value="${S}" />`, `<password>${S}</password>`],
  'strings.xml': [`<string name="api_key">${S}</string>`],
  'app.yml': [`  password: ${S}`, `- token: ${S} # note`],
  'app.properties': [`spring.datasource.password=${S}`, `db.password = ${S}`],
  'app.toml': [`password = "${S}"`],
  'notebook.ipynb': [`    "password = \\"${S}\\"\\n",`],
}

for (const [name, lines] of Object.entries(code)) {
  test(`finds secrets in ${name}`, () => {
    for (const line of lines) {
      const text = `before\n${line}\nafter`
      assert.equal(hide(text, scan(text, rulesFor(name))), text.replace(S, '[HIDDEN]'), line)
    }
  })
}

test('ignores ordinary code', () => {
  for (const [name, line] of [
    ['a.py', 'password = getpass.getpass()'],
    ['a.py', 'password = os.environ["DB_PASSWORD_2"]'],
    ['a.py', 'def login(user: str, password: str = None):'],
    ['a.py', 'fields = ["username", "password", "email"]'],
    ['a.py', 'token = tokens[index1]'],
    ['a.py', 'if token == "lambda":'],
    ['a.py', 'dsn = "user=%(user)s;password=%(password)s"'],
    ['a.py', 'load("DER", password=user_input)'],
    ['a.js', 'PASSWORD: 0x0002000,'],
    ['a.config', 'Version=4.0.0.0, PublicKeyToken=b77a5c561934e089'],
    ['a.cpp', 'X509GrantToken::CreateX509Assertion'],
    ['a.ts', 'const passwordLabel = "Your secret word"'],
    ['a.ts', 'errors.password = "Password is required"'],
    ['a.ts', '<input type="password" name="password" placeholder="Password">'],
    ['a.ts', 'headers: { token: `${user.token}` }'],
    ['a.ts', 'apiKey: config.services.apiKey2,'],
    ['App.java', 'String password = request.getParameter("password");'],
    ['App.java', 'String token = secrets.getSecret("database-main");'],
    ['main.go', 'password := os.Getenv("DB_PASSWORD")'],
    ['app.cs', 'var c = $"Server=db;Password={password};";'],
    ['db.sql', 'SELECT password FROM users WHERE id = 12345678'],
    ['app.yml', 'password: ${DB_PASSWORD}'],
    ['app.yml', 'secretName: database-login'],
    ['strings.xml', '<string name="password_hint">Choose something long</string>'],
  ]) {
    assert.deepEqual(scan(line, rulesFor(name)).map((f) => line.slice(f.start, f.end)), [], line)
  }
})
