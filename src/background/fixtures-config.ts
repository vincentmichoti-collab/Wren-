// Where the fixture server answers (fixtures/server.mjs). Two hosts, so that a frame from the other one is cross-site.
// The port follows the autorun build's address (fixtures/autorun.mjs sets WXT_AUTORUN_URL from FIXTURE_PORT), so runs
// on different ports, by sessions working at the same time, each reach their own fixture server.
function buildPort(): number {
  try {
    return Number(new URL(import.meta.env.WXT_AUTORUN_URL ?? '').port) || 8787;
  } catch {
    return 8787;
  }
}
export const FIXTURE_PORT = buildPort();
export const FIXTURE_ORIGIN = `http://localhost:${FIXTURE_PORT}`;
export const FIXTURE_CROSS_ORIGIN = `http://127.0.0.1:${FIXTURE_PORT}`;
