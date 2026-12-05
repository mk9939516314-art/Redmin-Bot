// After the bot has logged in once, run: npm run export-auth
// Copy the printed value into the AUTH_CACHE_B64 env variable on your host,
// so the bot never asks to log in again even if the host wipes its disk.
const fs = require('fs'); const path = require('path')
const dir = path.resolve(process.env.AUTH_FOLDER || path.join(__dirname, '..', 'auth'))
const files = {}
for (const f of fs.readdirSync(dir)) files[f] = fs.readFileSync(path.join(dir, f), 'utf8')
console.log(Buffer.from(JSON.stringify(files)).toString('base64'))
