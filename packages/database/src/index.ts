export const databasePackage = Object.freeze({
  provider: 'postgresql',
  orm: 'prisma',
  schemaImplemented: true,
  phase: 'database-core',
} as const);
