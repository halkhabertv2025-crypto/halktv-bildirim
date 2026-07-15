import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/client/client.js';

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error('DATABASE_URL is required for database seeding.');
}

if (process.env.NODE_ENV === 'production') {
  throw new Error('Development seed is disabled in production.');
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
});

const permissions = [
  ['notifications.read', 'View notifications'],
  ['notifications.create', 'Create and edit notification drafts'],
  ['notifications.approve', 'Approve or reject notifications'],
  ['notifications.send', 'Queue or schedule notifications'],
  ['notifications.cancel', 'Cancel notifications'],
  ['devices.read', 'View devices and subscriptions'],
  ['devices.manage', 'Deactivate or purge devices'],
  ['segments.read', 'View audience segments'],
  ['segments.manage', 'Create and manage audience segments'],
  ['analytics.read', 'View analytics'],
  ['users.read', 'View administrative users'],
  ['users.manage', 'Manage administrative users and roles'],
  ['api_keys.manage', 'Manage scoped API keys'],
  ['settings.manage', 'Manage organization and provider settings'],
  ['audit.read', 'View audit history'],
  ['audit.export', 'Export audit history'],
  ['operations.manage', 'Manage operational recovery actions'],
] as const;

const roles = [
  ['owner', 'Owner', 'Full organization authority'],
  ['admin', 'Admin', 'Users, settings, operations and audit administration'],
  ['editor', 'Editor', 'Notification drafting and newsroom workflows'],
  ['approver', 'Approver', 'Notification approval and rejection'],
  ['viewer', 'Viewer', 'Read-only operational access'],
  ['api_operator', 'API Operator', 'Scoped CMS notification operations'],
] as const;

const topics = [
  ['breaking-news', 'Breaking News'],
  ['politics', 'Politics'],
  ['economy', 'Economy'],
  ['world', 'World'],
  ['sports', 'Sports'],
  ['culture', 'Culture'],
  ['technology', 'Technology'],
] as const;

const rolePermissionCodes: Readonly<Record<(typeof roles)[number][0], readonly string[]>> = {
  owner: permissions.map(([code]) => code),
  admin: [
    'notifications.read',
    'devices.read',
    'devices.manage',
    'segments.read',
    'analytics.read',
    'users.read',
    'users.manage',
    'api_keys.manage',
    'settings.manage',
    'audit.read',
    'audit.export',
    'operations.manage',
  ],
  editor: [
    'notifications.read',
    'notifications.create',
    'notifications.cancel',
    'devices.read',
    'segments.read',
    'analytics.read',
  ],
  approver: ['notifications.read', 'notifications.approve', 'analytics.read'],
  viewer: ['notifications.read', 'devices.read', 'segments.read', 'analytics.read'],
  api_operator: [
    'notifications.read',
    'notifications.create',
    'notifications.send',
    'notifications.cancel',
  ],
};

async function main(): Promise<void> {
  let organization = await prisma.organization.findFirst({
    where: { slug: { equals: 'pulse-development', mode: 'insensitive' }, deletedAt: null },
  });

  organization ??= await prisma.organization.create({
    data: {
      name: 'Pulse Development',
      slug: 'pulse-development',
      status: 'ACTIVE',
      defaultTimezone: 'Europe/Istanbul',
      defaultLocale: 'tr-TR',
    },
  });

  await prisma.organizationSettings.upsert({
    where: { organizationId: organization.id },
    update: {},
    create: { organizationId: organization.id },
  });

  const permissionIds = new Map<string, string>();

  for (const [code, description] of permissions) {
    const permission = await prisma.permission.upsert({
      where: { code },
      update: { description },
      create: { code, description },
    });
    permissionIds.set(code, permission.id);
  }

  for (const [slug, name, description] of roles) {
    let role = await prisma.role.findFirst({
      where: {
        organizationId: organization.id,
        slug: { equals: slug, mode: 'insensitive' },
      },
    });

    if (role) {
      role = await prisma.role.update({
        where: { id: role.id },
        data: { name, description, isSystem: true },
      });
    } else {
      role = await prisma.role.create({
        data: { organizationId: organization.id, slug, name, description, isSystem: true },
      });
    }

    for (const permissionCode of rolePermissionCodes[slug]) {
      const permissionId = permissionIds.get(permissionCode);
      if (!permissionId) {
        throw new Error(`Seed permission is missing: ${permissionCode}`);
      }

      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId } },
        update: {},
        create: { roleId: role.id, permissionId },
      });
    }
  }

  for (const [slug, name] of topics) {
    const topic = await prisma.topic.findFirst({
      where: {
        organizationId: organization.id,
        slug: { equals: slug, mode: 'insensitive' },
        deletedAt: null,
      },
    });

    if (topic) {
      await prisma.topic.update({
        where: { id: topic.id },
        data: { name, isDefault: true, isPublic: true },
      });
    } else {
      await prisma.topic.create({
        data: {
          organizationId: organization.id,
          slug,
          name,
          isDefault: true,
          isPublic: true,
        },
      });
    }
  }
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (error: unknown) => {
    console.error(error);
    await prisma.$disconnect();
    process.exitCode = 1;
  });
