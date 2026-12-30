// Run the same suite from PowerShell and Unix shells, including isolated PostgreSQL tests.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
const result = spawnSync(
  process.execPath,
  [
    vitest,
    'run',
    '--minWorkers=1',
    '--maxWorkers=2',
    '--testTimeout=30000',
    'server/routes/equipment.postgres.test.ts',
    'server/services/equipmentDashboard.test',
    'server/services/cableEndLocations.test',
    'shared/equipment',
    'src/api/equipment.test',
    'src/pages/Equipment/',
    'src/pages/ProjectDetails/EquipmentDashboard.test',
    'CableDetails.test',
    'CableListTab.test',
    'ProjectFilesTab.test',
    'RoutingsViewerTab.test',
    'modelLocationMatch',
    'useCableListSection',
  ],
  {
    env: { ...process.env, WFC_EQUIPMENT_POSTGRES: '1' },
    stdio: 'inherit',
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
