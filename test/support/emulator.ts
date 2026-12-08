import path from 'node:path';
import admin from 'firebase-admin';
import type { Database } from 'firebase-admin/database';
import { GenericContainer, Wait } from 'testcontainers';

const projectId = 'demo-project';

const supportFile = (name: string) =>
  path.join(process.cwd(), 'test', 'support', 'firebase', name);

export type StartedDatabaseEmulator = {
  database: Database;
  /** A client that is not signed in, to which the security rules apply. */
  unauthenticatedDatabase: () => Database;
  stop: () => Promise<void>;
};

export type DatabaseEmulatorOptions = {
  /**
   * Loads `test/support/firebase/database.rules.json` through `firebase.json`,
   * as a service does with its own rules. The emulator applies rules from
   * `firebase.json` to the default instance, `<project id>-default-rtdb`, so
   * the database is that instance. Without it, the rules are open.
   */
  withRules?: boolean;
};

/** Starts the Firebase emulator suite in Docker and connects the Admin SDK to its Realtime Database. */
export const startDatabaseEmulator = async ({
  withRules = false,
}: DatabaseEmulatorOptions = {}): Promise<StartedDatabaseEmulator> => {
  const mounts = [
    {
      source: supportFile(
        withRules ? 'firebase.with-rules.json' : 'firebase.json',
      ),
      target: '/app/firebase.json',
      mode: 'ro' as const,
    },
    {
      source: supportFile('.firebaserc'),
      target: '/app/.firebaserc',
      mode: 'ro' as const,
    },
  ];
  if (withRules) {
    mounts.push({
      source: supportFile('database.rules.json'),
      target: '/app/database.rules.json',
      mode: 'ro' as const,
    });
  }

  const container = await new GenericContainer(
    'myfstartup/firebase-emulator-suite:15',
  )
    .withPlatform('linux/amd64')
    .withExposedPorts(4000, 8080, 9000)
    .withBindMounts(mounts)
    .withEnvironment({ PROJECT_ID: projectId })
    .withWaitStrategy(Wait.forHealthCheck())
    .start();

  const host = container.getHost();
  const databasePort = container.getMappedPort(9000);

  process.env.FIREBASE_DATABASE_EMULATOR_HOST = `${host}:${databasePort}`;
  process.env.GCLOUD_PROJECT = projectId;

  const namespace = withRules ? `${projectId}-default-rtdb` : projectId;
  const databaseURL = `http://${host}:${databasePort}?ns=${namespace}`;
  const name = `realtime-db-emulator-${Date.now()}`;

  const app = admin.initializeApp({ projectId, databaseURL }, name);
  let unauthenticatedApp: admin.app.App | undefined;

  return {
    database: admin.database(app),
    unauthenticatedDatabase: () => {
      // `null` makes the Admin SDK act as a client that is not signed in
      unauthenticatedApp ??= admin.initializeApp(
        { projectId, databaseURL, databaseAuthVariableOverride: null },
        `${name}-unauthenticated`,
      );
      return admin.database(unauthenticatedApp);
    },
    stop: async () => {
      await unauthenticatedApp?.delete();
      await app.delete();
      await container.stop();
    },
  };
};
