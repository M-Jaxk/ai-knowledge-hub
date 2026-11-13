const { resolve } = require('node:path');
try {
  process.loadEnvFile(resolve(__dirname, '../../.env'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const { PrismaClient, PlatformRole, UserStatus } = require('@prisma/client');
const { randomBytes, scryptSync } = require('node:crypto');

const prisma = new PrismaClient();
const cost = 32768;
const blockSize = 8;
const parallelization = 1;
const keyLength = 64;

function passwordHash(password) {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, keyLength, {
    N: cost,
    r: blockSize,
    p: parallelization,
    maxmem: 64 * 1024 * 1024,
  });
  return ['scrypt', cost, blockSize, parallelization, salt.toString('base64url'), key.toString('base64url')].join('$');
}

async function main() {
  const email = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const name = process.env.SUPER_ADMIN_NAME?.trim();
  const password = process.env.SUPER_ADMIN_PASSWORD;
  if (!email || !name || !password || password.length < 12 || password.length > 128) {
    throw new Error('Set SUPER_ADMIN_EMAIL, SUPER_ADMIN_NAME, and a 12–128 character SUPER_ADMIN_PASSWORD.');
  }

  const existingAdmin = await prisma.user.findFirst({ where: { platformRole: PlatformRole.SUPER_ADMIN } });
  if (existingAdmin) throw new Error('A platform super admin already exists; bootstrap is one-time only.');

  await prisma.user.create({
    data: {
      email,
      name,
      passwordHash: passwordHash(password),
      status: UserStatus.ACTIVE,
      platformRole: PlatformRole.SUPER_ADMIN,
    },
  });
  process.stdout.write(`Created platform super admin ${email}.\n`);
}

main()
  .catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
