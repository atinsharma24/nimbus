/**
 * @module index
 * @description Public API of @nimbus/db.
 * Import the db client and schema types from here.
 */

export { db, checkDatabaseReadiness } from './client';
export * from './schema';
export * from './repository';

// SQL builder for server-side database tooling and disposable integration checks.
export { sql } from 'drizzle-orm';
