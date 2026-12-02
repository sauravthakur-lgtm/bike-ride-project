// Admin account bootstrap. Operator-only (needs server and database access); there is
// deliberately no HTTP endpoint for creating admins.
//
//   npm run admin -- create --name "Full Name" --mobile 9816012345
//   npm run admin -- reset-password --mobile 9816012345
//
// The password is never a command-line argument (it would land in shell history and `ps`).
// It is prompted for (hidden, twice) on a terminal, or read from the first line of stdin:
//   printf '%s\n' "$ADMIN_PASSWORD" | npm run admin -- create --name ... --mobile ...
const readline = require('node:readline');
const { sequelize } = require('../src/config/database');
const { createAdmin, resetAdminPassword, ADMIN_MIN_PASSWORD } = require('../src/modules/admin/adminAccount.service');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (text) => {
      if (text.includes(question)) rl.output.write(text);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function readPassword() {
  if (process.stdin.isTTY) {
    const first = await promptHidden(`Password (min ${ADMIN_MIN_PASSWORD} chars, letters and digits): `);
    const second = await promptHidden('Repeat password: ');
    if (first !== second) throw new Error('Passwords do not match');
    return first;
  }
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  return input.split(/\r?\n/)[0];
}

(async () => {
  const command = process.argv[2];
  try {
    if (command === 'create') {
      const fullName = arg('name');
      const mobile = arg('mobile');
      if (!fullName || !mobile) throw new Error('Usage: npm run admin -- create --name "Full Name" --mobile 9816012345');
      const result = await createAdmin({ fullName, mobile, password: await readPassword() });
      console.log(`Admin created: id=${result.id} mobile=${result.mobile}. Sign in with POST /api/v1/auth/admin/login.`);
    } else if (command === 'reset-password') {
      const mobile = arg('mobile');
      if (!mobile) throw new Error('Usage: npm run admin -- reset-password --mobile 9816012345');
      const result = await resetAdminPassword({ mobile, password: await readPassword() });
      console.log(`Admin password reset: id=${result.id}; ${result.revokedSessions} session(s) signed out.`);
    } else {
      throw new Error('Commands: create, reset-password');
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
})();
