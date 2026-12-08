// scripts/init-db.ts
// One-off: create the encrypted registry database and its schema.
import { ensureRegistry } from '../src/namespaces';

async function initDatabase() {
  console.log('Initializing database...');
  try {
    await ensureRegistry();
    console.log('Database initialized successfully!');
    process.exit(0);
  } catch (error) {
    console.error('Error initializing database:', error);
    process.exit(1);
  }
}

void initDatabase();
