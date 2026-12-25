-- Commons Sweep: module behind the panel page "Commons Sweep" (view "commonssweep").
-- The daily run of commons-sweep on this router: whether it is on, which of its parts run, the
-- window its random time falls in, a dry run, a button to run it now, and its log.
-- The settings live in /etc/config/commonssweep, which /root/commons-sweep/run.sh reads.
-- What a run tells and to whom is in the file "connections" next to them, written here too and read
-- by sweep-notify.js. Tokens and the webhook's address never reach the page, only that they are there.
-- The credentials file is never read here beyond whether it is there: no password reaches the page.
-- /rpc only calls this module with an admin session.
local uci = require "uci"
local cjson = require "cjson"

local DIR = rawget(_G, "COMMONS_SWEEP_DIR") or "/root/commons-sweep"
local RUN = rawget(_G, "COMMONS_SWEEP_RUN") or os.execute
local CONFDIR = rawget(_G, "COMMONS_SWEEP_CONFDIR")

local CONFIG = "commonssweep"
local PARTS = { "fpc", "qi", "vi", "file", "queue", "talk", "sdc", "report" }
-- Off until it is turned on, as in run.sh.
local OFF = { sdc = true }
local LOG_LINES = 300
local ITEMS = 60
-- Whole numbers: default, least and most, as in run.sh. The QI and VI ones are Commons' own caps.
local NUMBERS = {
    qi_max = { 5, 1, 5 }, vi_max = { 2, 1, 2 }, queue_max = { 5, 1, 50 }, sdc_max = { 10, 1, 50 },
    edits_per_minute = { 0, 0, 60 }, tries = { 4, 1, 8 }, log_days = { 30, 7, 365 }
}
-- Category names: where the nominations come from, and where the promoted pictures are filed.
local CATEGORIES = { "qi_queue", "vi_queue", "fp_queue", "file_qi", "file_vi", "file_fp" }
local REPORT = { "report_qi", "report_vi", "report_fp", "report_uploads" }
local WHEN = { always = true, attention = true, errors = true }

local function exists(path)
    local f = io.open(path, "r")
    if not f then return false end
    f:close()
    return true
end

local function read(path)
    local f = io.open(path, "r")
    if not f then return nil end
    local s = f:read("*a")
    f:close()
    return s
end

local function lines(path)
    local out = {}
    local f = io.open(path, "r")
    if f then
        for l in f:lines() do out[#out + 1] = l end
        f:close()
    end
    return out
end

local function fail(msg)
    return { err_code = -1, err_msg = msg }
end

local function ran(cmd)
    local r = RUN(cmd)
    return r == 0 or r == true
end

local function cursor(to_write)
    local dir = CONFDIR or "/etc/config"
    if to_write and not exists(dir .. "/" .. CONFIG) then
        local f = io.open(dir .. "/" .. CONFIG, "w")
        if f then f:close() end
    end
    local c = CONFDIR and uci.cursor(CONFDIR, CONFDIR .. "/.save") or uci.cursor()
    if to_write and not c:get(CONFIG, "main") then c:set(CONFIG, "main", "main") end
    return c
end

local function hhmm(v)
    if type(v) ~= "string" then return nil end
    local h, m = v:match("^(%d%d):(%d%d)$")
    h, m = tonumber(h), tonumber(m)
    if h and m and h < 24 and m < 60 then return h * 60 + m end
end

local function flag(c, key, default)
    local v = c:get(CONFIG, "main", key)
    if v == nil then return default end
    return v == "1"
end

local function today()
    return os.date("%Y-%m-%d")
end

-- The day's planned time, as run.sh wrote it ("<date> <epoch>"), if it is today's.
local function planned()
    local d, at = (read(DIR .. "/state.plan") or ""):match("^(%S+)%s+(%d+)")
    if d == today() then return tonumber(at) end
end

local function tries()
    local d, n = (read(DIR .. "/state.tries") or ""):match("^(%S+)%s+(%d+)")
    if d == today() then return tonumber(n) end
    return 0
end

-- A run is going while its lock is there and the process that took it is alive.
local function running()
    local pid = tonumber((read(DIR .. "/.lock/pid") or ""):match("%d+"))
    return pid ~= nil and exists("/proc/" .. pid)
end

-- The dates that have a log, newest first.
local function log_dates()
    local out = {}
    local p = io.popen("ls " .. DIR .. "/logs 2>/dev/null")
    if p then
        for name in p:lines() do
            local d = name:match("^(%d%d%d%d%-%d%d%-%d%d)%.log$")
            if d then out[#out + 1] = d end
        end
        p:close()
    end
    table.sort(out, function (a, b) return a > b end)
    return out
end

-- Whether a line of the log is where a run begins, and whether it says it is a dry one. run.sh
-- writes "starting"; logs from before it did have only the sign-in.
local function begins(line)
    local text = line:match("^%d+%-%d+%-%d+ %d+:%d+:%d+ (.*)$") or ""
    if text:match("^starting") or text:match("^signed in as ") or text:match("^not signed in") then
        return true, text:find("dry run", 1, true) ~= nil
    end
    return false
end

-- One run in a log, given where its "exit N" line is: when, how, whether it was a dry run, and its
-- lines without the time: the summary ("= ..."), and what is to be looked at or went wrong. A run
-- cut before its "exit" is left out, and what is said after it (a message that could not be sent)
-- goes with it.
local function one_run(date, log, at)
    local time, code = log[at]:match("^(%d+%-%d+%-%d+ %d+:%d+:%d+) exit (%d+)$")
    local run = { date = date, time = time, code = tonumber(code), dry = false, summary = {}, items = {} }
    local from = at
    while from > 1 and not log[from - 1]:match("^%S+ %S+ exit %d+$") do
        from = from - 1
        local start, dry = begins(log[from])
        if start then
            run.dry = dry
            break
        end
    end
    local to = at
    while log[to + 1] and not begins(log[to + 1]) and not log[to + 1]:match("^%S+ %S+ exit %d+$") do to = to + 1 end
    -- with no start before the next exit, those lines are that run's (a log from before "starting")
    if log[to + 1] and not begins(log[to + 1]) then to = at end
    for i = from, to do
        local icon, text = log[i]:match("^%d+%-%d+%-%d+ %d+:%d+:%d+ (%S+) (.+)$")
        if icon == "=" then
            run.summary[#run.summary + 1] = text
        elseif (icon == "👁" or icon == "⚠" or icon == "✗") and #run.items < ITEMS then
            run.items[#run.items + 1] = icon .. " " .. text
        end
    end
    return run
end

-- The last real run, and the last dry run if there has been one after it.
local function last_runs(dates)
    local dry
    for _, d in ipairs(dates) do
        local log = lines(DIR .. "/logs/" .. d .. ".log")
        for i = #log, 1, -1 do
            if log[i]:match("^%S+ %S+ exit %d+$") then
                local run = one_run(d, log, i)
                if not run.dry then return run, dry end
                dry = dry or run
            end
        end
    end
    return nil, dry
end

-- How far this router's clock is from UTC, in minutes.
local function utc_offset()
    local sign, h, m = os.date("%z"):match("^([+-])(%d%d)(%d%d)$")
    if not sign then return 0 end
    return (sign == "-" and -1 or 1) * (h * 60 + m)
end

local function number(c, key)
    local n = NUMBERS[key]
    -- uci gives two values, and tonumber would take the second as its base.
    local raw = c:get(CONFIG, "main", key)
    local v = tonumber(raw or "")
    if v and v % 1 == 0 and v >= n[2] and v <= n[3] then return v end
    return n[1]
end

-- The days it runs on, 1 for Monday to 7 for Sunday, in order and once each.
local function days(v)
    if type(v) ~= "string" or not v:match("^[1-7]+$") then return nil end
    local out = ""
    for d = 1, 7 do
        if v:find(tostring(d), 1, true) then out = out .. d end
    end
    return out
end

-- A category's name as typed: with or without the namespace, never with what a title cannot have.
local function category(v)
    if type(v) ~= "string" then return nil end
    v = v:gsub("_", " "):match("^%s*(.-)%s*$")
    v = v:gsub("^[Cc]ategory%s*:%s*", "")
    if #v > 200 or v:find("[%c%[%]{}|<>#]") then return nil end
    return v
end

local function settings(c)
    local out = {
        enabled = flag(c, "enabled", true),
        dry_run = flag(c, "dry_run", false),
        window_from = c:get(CONFIG, "main", "window_from") or "06:00",
        window_to = c:get(CONFIG, "main", "window_to") or "21:00",
        parts = {}
    }
    for _, p in ipairs(PARTS) do out.parts[p] = flag(c, p, not OFF[p]) end
    out.days = days(c:get(CONFIG, "main", "days")) or "1234567"
    for k in pairs(NUMBERS) do out[k] = number(c, k) end
    for _, k in ipairs(CATEGORIES) do out[k] = c:get(CONFIG, "main", k) or "" end
    for _, k in ipairs(REPORT) do out[k] = flag(c, k, true) end
    return out
end

-- The two lines of the credentials file, as run.sh and the runner read them.
local function credentials()
    local s = read(DIR .. "/credentials") or ""
    return {
        user = s:match("COMMONS_USER%s*=%s*(.-)%s*COMMONS_PASSWORD") or s:match("COMMONS_USER%s*=%s*([^\r\n]*)"),
        has_password = s:match("COMMONS_PASSWORD%s*=%s*%S") ~= nil,
        password = s:match("COMMONS_PASSWORD%s*=%s*(%S+)")
    }
end

-- A bot password's user name is "Account@name"; signing in with the account's own password is
-- refused by the API, so a name without the @ part is refused here, with that reason.
local function bot_user(v)
    if type(v) ~= "string" then return nil end
    v = v:match("^%s*(.-)%s*$")
    if #v > 300 or v:find("[%c=]") then return nil end
    local account, bot = v:match("^([^@]+)@([%w_%-%.]+)$")
    if account and bot then return v end
end

local function bot_password(v)
    if type(v) ~= "string" then return nil end
    if v:match("^[%w]+$") and #v >= 8 and #v <= 128 then return v end
end

-- A file only root reads, written whole and renamed.
local function write_private(path, text)
    local tmp = path .. ".panel"
    os.execute("umask 077; : > '" .. tmp .. "'")
    local f = io.open(tmp, "w")
    if not f then return false end
    local ok = f:write(text)
    local closed = f:close()
    if ok and closed then
        os.execute("chmod 600 '" .. tmp .. "'")
        if os.rename(tmp, path) then return true end
    end
    os.remove(tmp)
    return false
end

local function connections()
    local ok, t = pcall(cjson.decode, read(DIR .. "/connections") or "{}")
    if not ok or type(t) ~= "table" then t = {} end
    for _, k in ipairs({ "telegram", "ntfy", "webhook" }) do
        if type(t[k]) ~= "table" then t[k] = nil end
    end
    if not WHEN[t.when] then t.when = "attention" end
    return t
end

local function filled(v)
    return type(v) == "string" and v ~= ""
end

-- The connections as the page may see them. The ntfy topic is shown: it is what the phone is
-- subscribed to by hand.
local function connections_shown()
    local t = connections()
    local tg, nt, wh = t.telegram or {}, t.ntfy or {}, t.webhook or {}
    return {
        when = t.when,
        telegram = { on = tg.on == true, has_token = filled(tg.token), chat = tg.chat or "", chat_name = tg.chat_name or "" },
        ntfy = { on = nt.on == true, server = nt.server or "", topic = nt.topic or "", has_token = filled(nt.token) },
        webhook = { on = wh.on == true, has_url = filled(wh.url), host = filled(wh.url) and wh.url:match("^%a+://([^/?#@]+)") or "" }
    }
end

-- https anywhere, http only inside the home network (as sweep-notify.js, which checks it again).
local function web_address(v)
    if type(v) ~= "string" or #v > 500 or v:find("[%c%s\"'<>\\]") then return nil end
    local scheme, host = v:match("^(https?)://([%w%.%-]+)")
    if not scheme or not v:match("^https?://[%w%.%-]+:?%d*[/?]?") or v:match("^https?://[^/?#]*@") then return nil end
    if scheme == "https" then return v end
    local b = tonumber(host:match("^172%.(%d+)%.") or "")
    if host:match("^[%d%.]+$") and (host:match("^192%.168%.") or host:match("^10%.") or host:match("^127%.") or
        (b and b >= 16 and b <= 31)) or host == "localhost" or host:match("%.lan$") or host:match("%.local$") or host:match("%.home%.arpa$") then
        return v
    end
end

local function notify(what)
    local p = io.popen("timeout 40 node " .. DIR .. "/sweep-notify.js --connections " .. DIR .. "/connections " ..
        what .. " 2>&1")
    if not p then return fail("could not start the check") end
    local out = p:read("*a") or ""
    p:close()
    local ok, t = pcall(cjson.decode, out:match("({.*})") or "")
    if not ok or type(t) ~= "table" then return { ok = false, reason = "no answer" } end
    return t
end

local M = {}

function M.get()
    local c = cursor()
    local dates = log_dates()
    local last, last_dry = last_runs(dates)
    return {
        now = os.time(),
        today = today(),
        settings = settings(c),
        installed = exists(DIR .. "/run.sh") and exists(DIR .. "/sweep-headless.js"),
        node = exists("/usr/bin/node"),
        credentials = (function ()
            local cr = credentials()
            return cr.user ~= nil and cr.user ~= "" and cr.has_password
        end)(),
        -- The user name, never the password: whether there is one is all the page is told.
        account = (function ()
            local cr = credentials()
            return { user = cr.user or "", has_password = cr.has_password }
        end)(),
        planned = planned(),
        done = (read(DIR .. "/state.done") or ""):match("^(%S+)") == today(),
        last_done = (read(DIR .. "/state.done") or ""):match("^(%S+)"),
        tries = tries(),
        day_off = not settings(c).days:find(tostring((os.date("*t").wday + 5) % 7 + 1), 1, true),
        connections = connections_shown(),
        running = running(),
        last = last,
        last_dry = last_dry,
        utc_offset = utc_offset(),
        dates = dates
    }
end

function M.set(args)
    if type(args) ~= "table" then return fail("bad arguments") end
    local c = cursor(true)
    for _, k in ipairs({ "enabled", "dry_run" }) do
        if args[k] ~= nil then
            if type(args[k]) ~= "boolean" then return fail("bad value: " .. k) end
            c:set(CONFIG, "main", k, args[k] and "1" or "0")
        end
    end
    if args.parts ~= nil then
        if type(args.parts) ~= "table" then return fail("bad value: parts") end
        for _, p in ipairs(PARTS) do
            local v = args.parts[p]
            if v ~= nil then
                if type(v) ~= "boolean" then return fail("bad value: " .. p) end
                c:set(CONFIG, "main", p, v and "1" or "0")
            end
        end
    end
    for _, k in ipairs(REPORT) do
        if args[k] ~= nil then
            if type(args[k]) ~= "boolean" then return fail("bad value: " .. k) end
            c:set(CONFIG, "main", k, args[k] and "1" or "0")
        end
    end
    for k, n in pairs(NUMBERS) do
        local v = args[k]
        if v ~= nil then
            if type(v) ~= "number" or v % 1 ~= 0 or v < n[2] or v > n[3] then return fail("bad value: " .. k) end
            c:set(CONFIG, "main", k, string.format("%d", v))
        end
    end
    if args.days ~= nil then
        local d = days(args.days)
        if not d then return fail("bad value: days") end
        c:set(CONFIG, "main", "days", d)
    end
    for _, k in ipairs(CATEGORIES) do
        if args[k] ~= nil then
            local v = category(args[k])
            if not v then return fail("bad value: " .. k) end
            if v == "" then c:delete(CONFIG, "main", k) else c:set(CONFIG, "main", k, v) end
        end
    end
    local from = args.window_from ~= nil and hhmm(args.window_from)
    local to = args.window_to ~= nil and hhmm(args.window_to)
    if args.window_from ~= nil and not from then return fail("bad value: window_from") end
    if args.window_to ~= nil and not to then return fail("bad value: window_to") end
    local old = settings(c)
    from = from or hhmm(old.window_from)
    to = to or hhmm(old.window_to)
    if to - from < 30 then return fail("the window must be at least 30 minutes") end
    local moved = (args.window_from and args.window_from ~= old.window_from) or
        (args.window_to and args.window_to ~= old.window_to)
    if args.window_from then c:set(CONFIG, "main", "window_from", args.window_from) end
    if args.window_to then c:set(CONFIG, "main", "window_to", args.window_to) end
    if not c:commit(CONFIG) then return fail("could not save the settings") end
    -- A new window gets a new time for today, unless today's run is done already.
    if moved and (read(DIR .. "/state.done") or ""):match("^(%S+)") ~= today() then
        os.remove(DIR .. "/state.plan")
    end
    return { saved = true }
end

-- "Run Now": run.sh --today runs it in the background as the day's run, and with dry, run.sh --try
-- runs it writing nothing on Commons; the page follows it through get() and the log.
function M.run_now(args)
    local dry = type(args) == "table" and args.dry == true
    if running() then return fail("a run is going already") end
    if not exists(DIR .. "/run.sh") then return fail("not installed") end
    if not ran(DIR .. (dry and "/run.sh --try" or "/run.sh --today") .. " >/dev/null 2>&1 &") then return fail("could not start the run") end
    return { started = os.time() }
end

-- The bot user name and password. A password left out keeps the one saved. The file is
-- written whole and renamed, readable by root only.
function M.set_credentials(args)
    if type(args) ~= "table" then return fail("bad arguments") end
    local user = bot_user(args.user)
    if not user then return fail("the user name must look like Account@botname") end
    local password
    if args.password == nil or args.password == "" then
        password = credentials().password
        if not password then return fail("a password is needed") end
    else
        password = bot_password(args.password)
        if not password then return fail("the password must be 8 to 128 letters and digits") end
    end
    if not write_private(DIR .. "/credentials", "COMMONS_USER=" .. user .. "\nCOMMONS_PASSWORD=" .. password .. "\n") then
        return fail("could not save the credentials")
    end
    return { saved = true, user = user }
end

-- "Test": signs in to Commons with what is saved, and nothing more (a few seconds).
function M.check_credentials()
    if not credentials().has_password then return fail("no credentials saved") end
    local p = io.popen("timeout 40 node " .. DIR .. "/sweep-headless.js --credentials " .. DIR ..
        "/credentials --check 2>&1")
    if not p then return fail("could not start the check") end
    local out = p:read("*a") or ""
    p:close()
    local who = out:match("signed in as (.-) %(check only%)")
    if who then return { ok = true, user = who } end
    local why = out:match("stopped: ([^\n]+)") or out:match("([^\n]+)%s*$") or "no answer"
    return { ok = false, reason = why }
end

-- One connection as typed, or when a run is told. A secret left out keeps the one saved; "forget"
-- deletes the connection whole.
function M.set_connection(args)
    if type(args) ~= "table" then return fail("bad arguments") end
    local t = connections()
    if args.when ~= nil then
        if not WHEN[args.when] then return fail("bad value: when") end
        t.when = args.when
    end
    local name = args.name
    if name ~= nil then
        if name ~= "telegram" and name ~= "ntfy" and name ~= "webhook" then return fail("bad value: name") end
        if args.on ~= nil and type(args.on) ~= "boolean" then return fail("bad value: on") end
        local e = t[name] or {}
        if args.on ~= nil then e.on = args.on end
        if name == "telegram" then
            if filled(args.token) then
                if #args.token > 100 or not args.token:match("^%d+:[%w_%-]+$") or #args.token < 24 then
                    return fail("that is not a bot token")
                end
                -- Another bot does not know the chat of the one before.
                if args.token ~= e.token then e.chat, e.chat_name, e.on = nil, nil, false end
                e.token = args.token
            end
            if args.chat ~= nil then
                if type(args.chat) ~= "string" or #args.chat > 64 or
                    not (args.chat == "" or args.chat:match("^%-?%d+$") or args.chat:match("^@[%w_]+$")) then
                    return fail("bad value: chat")
                end
                e.chat = args.chat
                e.chat_name = type(args.chat_name) == "string" and args.chat_name:gsub("%c", ""):sub(1, 240) or nil
            end
            if e.on and not (filled(e.token) and filled(e.chat)) then return fail("it needs a token and a chat") end
        elseif name == "ntfy" then
            if args.server ~= nil then
                if args.server ~= "" and not web_address(args.server) then return fail("bad value: server") end
                -- A token is for its server only.
                if args.server ~= (e.server or "") then e.token = nil end
                e.server = args.server
            end
            if args.topic ~= nil then
                if type(args.topic) ~= "string" or #args.topic > 64 or args.topic:find("[^%w_%-]") then
                    return fail("bad value: topic")
                end
                e.topic = args.topic
            end
            if filled(args.token) then
                if #args.token > 200 or not args.token:match("^[%w_%-%.]+$") then return fail("bad value: token") end
                e.token = args.token
            end
            if e.on and not filled(e.topic) then return fail("it needs a topic") end
        else
            if filled(args.url) then
                if not web_address(args.url) then
                    return fail("the address must be https, or http inside the home network")
                end
                e.url = args.url
            end
            if e.on and not filled(e.url) then return fail("it needs an address") end
        end
        t[name] = e
        if args.forget == true then t[name] = nil end
    end
    if not write_private(DIR .. "/connections", cjson.encode(t)) then return fail("could not save the connection") end
    return { saved = true, connections = connections_shown() }
end

-- "Test": sends one message there, whether it is on or not.
function M.check_connection(args)
    local name = type(args) == "table" and args.name
    if name ~= "telegram" and name ~= "ntfy" and name ~= "webhook" then return fail("bad value: name") end
    return notify("--test " .. name)
end

-- Who has written to the Telegram bot lately, for the page to offer as its chat.
function M.check_telegram_chats()
    return notify("--telegram-chats")
end

-- One day's log, its last lines: what the sweep says, and with all, everything that was written.
function M.log(args)
    local d = type(args) == "table" and args.date
    if type(d) ~= "string" or not d:match("^%d%d%d%d%-%d%d%-%d%d$") then return fail("bad value: date") end
    local all = lines(DIR .. "/logs/" .. d .. ".log")
    if args.all ~= true then
        local said = {}
        for _, l in ipairs(all) do
            if l:match("^%d%d%d%d%-%d%d%-%d%d %d%d:%d%d:%d%d %S") then said[#said + 1] = l end
        end
        all = said
    end
    local from = math.max(1, #all - LOG_LINES + 1)
    local out = {}
    -- Where the run cut in two began, so that it is still known for what it is.
    for i = from - 1, 1, -1 do
        if all[i]:match("^%S+ %S+ exit %d+$") then break end
        if begins(all[i]) then
            out[1] = all[i]
            break
        end
    end
    for i = from, #all do out[#out + 1] = all[i] end
    return { date = d, lines = out, cut = from > 1 }
end

return M
