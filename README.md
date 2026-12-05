# 🤖 Redmin — Bedrock AI Builder Player

Ye bot tere Bedrock server pe **ek normal player ki tarah** join karta hai: koi OP nahi, koi command nahi.
Ye khud chalta hai, jump karta hai, lakdi/mitti/patthar todta hai, items uthata hai aur haath se block laga ke builds banata hai.
Ye 24×7 online rehta hai aur disconnect ya death ke baad khud wapas aa jata hai. Iska dimaag free AI API (Groq/Gemini) se chalta hai.

---

## 1. Server setting (offline mode — koi account nahi chahiye)
Server ki `server.properties` me ye set karo aur server restart karo:
```
online-mode=false
```
Bot `Redmin` naam se bina kisi Xbox/Microsoft account ke join karega.
Allow-list ON hai to console me `allowlist add Redmin` karo.

## 2. AI key (optional, free)
https://console.groq.com/keys se key banao. Bina key ke bhi bot keyword mode me chalta hai.

## 3. 24×7 chalana (GitHub se)
Code isi GitHub repo me rehta hai. Jo bhi device bot chalayega wo yahin se code leta hai aur har 5 min me naya update check karta hai. Main repo me change push karunga to bot khud update hoke restart ho jaayega.

### Option A — Purana Android phone (free, koi account nahi)
Phone ko charger + WiFi pe chhod do. Termux F-Droid se install karo, phir:
```bash
pkg update && pkg install -y nodejs git
git clone https://github.com/mk9939516314-art/Redmin-Bot
cd Redmin-Bot
cp .env.example .env && nano .env     # AI_API_KEY daalo (optional)
termux-wake-lock
bash run.sh
```
`run.sh` bot ko hamesha chalu rakhta hai: crash, update ya server restart ho to 10 sec me wapas aa jaata hai.

### Option B — Koi bhi Linux PC / VPS / hosting panel
Same commands: `git clone ...`, `cd Redmin-Bot`, `bash run.sh`. Panel me start command `bash run.sh` rakho.

### Live test (GitHub Actions)
Repo ke **Actions → Live join test → Run workflow** se bot 10–30 min ke liye asli server pe join karta hai aur log `bot-log` me save hota hai. Ye sirf testing ke liye hai, 24×7 hosting ke liye nahi.

## 4. Game me kaise use kare
Bot ka naam (ya "bot") leke normal chat me bolo. AI samajh ke khud action leta hai:

| Bolo | Bot kya karega |
|---|---|
| `bot ek 7x7 ghar bana` | Tere saamne ghar banayega (floor, deewar, door, khidki, chhat) |
| `bot yaha ek tower bana 10 uncha` | Tower with battlements |
| `bot 15 lambi deewar bana` / `bridge bana` / `pyramid bana` | Wo structure |
| `bot ek chhota mandir/statue/design bana` | AI khud custom block design banata hai |
| `bot 64 lakdi la` / `mitti la` / `patthar la` | Khud jaa ke tod ke laayega |
| `bot follow kar` / `idhar aa` / `ruk` | Follow karega, aayega, ruk jaayega |
| `bot inventory` / `bot sab de de` | Batayega kya hai / items drop karega |
| `bot sethome` / `bot ghar ja` | Home yaad rakhega / wapas jaayega |

Blocks na hon to bot khud lakdi → patthar → mitti collect karta hai (`AUTO_GATHER=true`). Tu bhi bot ke paas blocks drop kar sakta hai, wo utha lega.

Idle time pe ye online member ki tarah behave karta hai: logon ko dekhta hai, hi bolta hai, ghoomta hai (AFK kick nahi hota) aur stock kam ho to lakdi jama karta hai.

**AI key ke bina** bhi chalega: tab keyword mode me upar wale commands samajhta hai.

---

## 5. Status page / Debug
- `http://<host>:3000` — online/offline, position, inventory, current task, live logs, login code
- `/health` — uptime pinger ke liye
- Agar kuch galat ho to `.env` me `DEBUG_BOT=true` karke logs dekho.

## 6. Abhi ki limits (honest)
- **Crafting nahi karta** (logs/cobblestone/dirt ko jaise hai waise use karta hai). Planks, glass ya koi aur block chahiye to drop kar do.
- Khaana khana, mobs se ladna, chest kholna abhi nahi.
- Builds ki max size: ghar 15×15, tower 10 uncha, custom 300 blocks. Isse bade builds ke liye scaffolding chahiye.
- Server ki anti-cheat strict ho to movement me thoda rubber-band ho sakta hai. Bot server ki correction maan leta hai aur aage badh jaata hai.

## Files
`src/bot.js` protocol + movement + mining/placing · `src/world.js` chunks · `src/physics.js` · `src/pathfinder.js` A* ·
`src/builder.js` blueprints · `src/gatherer.js` resources · `src/brain.js` AI · `src/controller.js` tasks + idle life · `src/index.js` 24×7 runner + status page
Tests: `npm test` (protocol packets + offline world simulation).
