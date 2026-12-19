// Lock files. bot.lock: one engine owner at a time (the bot and the offline tester each start an engine that needs
// ~27 GB of RAM). cdp-PORT.lock: one bot per Chrome debugging port. A lock is a file holding the owner's process id;
// a lock left by a crashed process is taken over.
import fs from 'node:fs';
import path from 'node:path';

// busy(pid), if given, words the error when another live process holds the lock.
export function takeLock(file, busy) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { fs.writeFileSync(file, String(process.pid), { flag: 'wx' }); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const pid = +fs.readFileSync(file, 'utf8');
    // An empty or garbled file is stale (process 0 would mean "this process group" and always look alive). EPERM means
    // the process exists but belongs to someone this one may not signal (an elevated bot, say): alive.
    let alive = false;
    if (Number.isInteger(pid) && pid > 0) try { process.kill(pid, 0); alive = true; } catch (err) { alive = err.code === 'EPERM'; }
    if (alive && pid !== process.pid) throw new Error(busy ? `${busy(pid)}; if it is not running, delete ${file}` : `the bot or the tester is already running (process ${pid}); if it is not, delete ${file}`);
    fs.writeFileSync(file, String(process.pid));
  }
  let held = true;
  return () => { if (held) { held = false; try { if (+fs.readFileSync(file, 'utf8') === process.pid) fs.unlinkSync(file); } catch {} } };
}
