// Test entry only. Control travels over an inherited Node IPC channel, never a socket listener.
const electron = require('electron');
if (
  !process.send ||
  !process.argv.includes('--remote-debugging-pipe') ||
  !process.env.SPECPILOT_DESKTOP_DATA_DIR
)
  throw Error('Smoke harness required');
process.on('message', async ({ id, source, arg }) => {
  if (!source) {
    electron.app.quit();
    return;
  }
  try {
    const value = await Function('return (' + source + ')')()(electron, arg);
    process.send({ id, value });
  } catch (error) {
    process.send({ id, error: String(error) });
  }
});
require('../dist/main.cjs');
