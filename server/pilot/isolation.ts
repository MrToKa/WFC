// The isolated listener and its owner command never need assistant or connector
// credentials. Even empty settings indicate a mixed deployment environment.
const excluded =
  /^(?:(?:WFC_(?:PILOT_)?)?(?:ASSISTANT|AI|OPENAI|AZURE_OPENAI|MCP|WAREHOUSE|REVIT|ACCOUNT_KEY)(?:_|$))/i;

export function assertIsolatedEnvironment(env: NodeJS.ProcessEnv = process.env) {
  if (Object.keys(env).some((name) => excluded.test(name) && env[name] !== undefined)) {
    throw Error('Remove assistant and connector settings from the pilot environment');
  }
}
