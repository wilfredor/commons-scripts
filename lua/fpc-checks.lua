-- Module:FPC checks
--
-- Points out, on each nomination of [[Commons:Featured picture candidates]],
-- what [[Commons:Featured picture candidates/rules]] says does not count or
-- is not allowed, as far as it can be read from the pages themselves:
--
--   * a nominator with more than two active nominations, or more than two
--     active delisting nominations (general rule 11 and the delisting rules);
--   * a person with more than one vote in the same nomination, or in the
--     same alternative of it;
--   * votes added after the end of the voting period (rule 1);
--   * votes by IP addresses or temporary accounts, and unsigned votes
--     (rule 4: only registered contributors vote);
--   * an {{FPX}} on a nomination that has supports other than the
--     nominator's (rule 9);
--   * a result that the votes that count do not give, once the vote is
--     over: the one in the results template, or the one FPCBot is going to
--     write (the featuring and delisting rules);
--   * the same picture in two open nominations.
--
-- It reads the votes the way FPCBot does (User:FPCBot, fpc.py): the same
-- lists of vote templates, and the same filter_content(), so comments, struck
-- text, nowiki, {{Strikethrough}}, image notes and collapse boxes hold no
-- votes. It does not decide any result. FPCBot counts every vote template it
-- finds, a duplicate or a late one included, and a person reviews that count;
-- this module is there for that person and for the voters.
--
-- What it cannot see: the 10 days and 100 edits of rule 4. A module has no
-- access to a user's registration date or contributions, so that part is
-- left to an edit filter or to scripts (see the documentation).
--
--   {{#invoke:FPC checks|flag|<end of voting, Unix time>}}
--       The box for one nomination, called from {{FPVotingPeriodFlag}}, which
--       every nomination has under its heading with exactly that number.
--       Empty when there is nothing to say. On the nomination's own page it
--       reads only that page, so rule 11, which needs all the others, shows
--       on the FPC page and the candidate list.
--   {{#invoke:FPC checks|report}}
--       A table of every nomination on the candidate list; |list= reads a
--       monthly log instead, |problems=only keeps the rows with something to
--       look at.
--   {{#invoke:FPC checks|nomination|<nomination page>}}
--       The box for any nomination page, on the list or not.

local p = {}

local CANDIDATE_LIST = 'Commons:Featured picture candidates/candidate list'
local INDEX_MODULE = 'Module:FPC checks/index'
local RULES_LINK = '[[Commons:Featured picture candidates/rules#General rules|rules]]'

local DAY = 86400
-- Rule 1: "The voting period is 9 complete days counted from the nomination.
-- [...] Votes added on day 10 and after are not counted."
local VOTING_DAYS = 9
-- Rules of the 5th day, counted the way FPCBot counts them.
local FIFTH_DAY = 5
-- Rule 11: "Only two active nominations by the same user (that is,
-- nominations under review and not yet closed) are allowed." Delistings have
-- two more of their own.
local ACTIVE_CAP = 2
-- A nomination stays on the list for a while after its vote ends, until the
-- count is reviewed and FPCBot archives it. After this many days the box is
-- not worked out at all, so the forty thousand closed nominations that use
-- {{FPVotingPeriodFlag}} cost nothing and never read the candidate list.
local SHOW_DAYS_AFTER_END = 30

local MONTHS = {
	January = 1, February = 2, March = 3, April = 4, May = 5, June = 6,
	July = 7, August = 8, September = 9, October = 10, November = 11, December = 12
}
local MONTH_NAMES = {
	'January', 'February', 'March', 'April', 'May', 'June',
	'July', 'August', 'September', 'October', 'November', 'December'
}

-- The vote templates exactly as fpc.py lists them in SUPPORT_TEMPLATES,
-- OPPOSE_TEMPLATES, NEUTRAL_TEMPLATES, DELIST_TEMPLATES and KEEP_TEMPLATES
-- (Zitrax/FPCBot, December 2026), so this module and the bot never part over
-- what is a vote. Only [..] classes and a trailing ? are used in them, which
-- expand() turns into the plain names. The comment templates are listed so
-- that they are never taken for votes; a vote template on the same line still
-- is one, as it is for FPCBot.
local TEMPLATES = {
	support = {
		'[Ss]upport', '[Ss]upp?', '[Ss]', '[Vv]ote[ _]support', '[Ss]trong[ _]support',
		'[Ss]Support', '[Ww]eak[ _]support', '[Ww]eak[ _][Ss]', '[Ww]Support',
		'[Aa][ _]favore?', '[Aa][ _]favuri', '[Aa]poio', '[AaÁá][ _]fabor', '[Dd]estek',
		'[Kk]yllä', '[Oo]ui', '[Pp]our', '[Pp]ro', '[Pp]RO', '[Ss][Ff]or', '[Ss]amþykkt',
		'[Ss]im', '[Ss]tödjer', '[Ss]ubteno', '[Ss]up', '[Ss]í', '[Tt]acaíocht', '[Tt]ak',
		'[Tt]aurä', '[Vv]oor', '[Yy]es', '[Υυ]πέρ', '[Зз]а', '[Пп]адтрымліваю', 'דעב',
		'เห็นด้วย', 'ჰო', '支持', '賛成', '찬성',
	},
	oppose = {
		'[Oo]ppose', '[Oo]pp', '[Oo]', '[Ss]trong[ _]oppose', '[Ss]Oppose',
		'[Ww]eak[ _]oppose', '[Ww]eak[ _][Oo]', '[Ww]eako', 'FPX[ _]contested',
		'[Cc]ontr[aeo]', '[Cc]ontrario', '[Cc]untrariu', '[Dd]iscordo', '[Dd]íliostaigh',
		'[Ee]i', '[Ee]n[ _]contra', '[Ii][ _]gcoinne', '[Kk]ar[sş]i', '[Kk]ontra',
		'[Kk]ontraŭi', '[Ll]ivari', '[Mm]autohe', '[Mm]ot', '[Nn]ein', '[Nn]ie', '[Nn]o',
		'[Nn]ão', '[Oo]pponera', '[Ss]tödjer[ _]ej', '[Tt]egen', '[Áá][ _]móti',
		'[Пп]ротив', '[Сс]упраць', 'נגד', 'ไม่เห็นด้วย', '反対', '除外', '반대',
	},
	neutral = {
		'[Nn]eutral', '[Nn]eu', '[Nn]', '[Vv]n', '[Hh]lutlaus', '[Nn]eodrach',
		'[Nn]eutr[aeo]', '[Nn]eutrale', '[Nn]eŭtrala', '[Nn]iutrali', '[Nn]øytral',
		'[Oo]partisk', '[Tt]arafs[iı]z', '[Вв]оздерживаюсь', '[Вв]оздржан',
		'[Нн]эўтральна', 'נמנע', 'เป็นกลาง', '中立', '중립',
	},
	delist = { '[Dd]elist' },
	keep = {
		'[Kk]eep', '[Kk]', '[Vv]ote[ _]keep', '[Vv]keep', '[Vv]k', '[Ss]trong[ _]keep',
		'[Ww]eak[ _]keep', '[Ww]k', '[Vv]wk', '[Bb]ehalten', '[Bb]ehold', '[Bb]ehåll',
		'[Cc]onserver', '[Gg]arder', '[Mm]antenere?', '[Mm]anter', '[Ss]avi', '[Зз]адржи',
		'เก็บ', '保留', '維持',
	},
	comment = { '[Cc]omment', '[Cc]mt', '[Ii]nfo', '[Qq]uestion', '[Rr]equest' },
	-- FPCBot's WITHDRAWN_FPX_FPD_REGEX.
	withdrawn = { '[Ww]ithdrawn?', '[Ww]dn' },
	fpx = { '[Ff]PX' },
	fpd = { '[Ff]PD' },
}

--------------------------------------------------------------------------------
-- Small helpers
--------------------------------------------------------------------------------

-- "[Ss]upp?" -> Sup, Supp, sup, supp. Characters are read whole, so the
-- Greek, Cyrillic and accented classes expand like the Latin ones.
local function expand(pattern)
	local chars = mw.text.split(pattern, '')
	local tokens, i = {}, 1
	while i <= #chars do
		local c = chars[i]
		if c == '[' then
			local alternatives = {}
			i = i + 1
			while i <= #chars and chars[i] ~= ']' do
				alternatives[#alternatives + 1] = chars[i]
				i = i + 1
			end
			tokens[#tokens + 1] = alternatives
		elseif c == '?' and #tokens > 0 then
			table.insert(tokens[#tokens], '')
		else
			tokens[#tokens + 1] = { c }
		end
		i = i + 1
	end
	local out = { '' }
	for _, alternatives in ipairs(tokens) do
		local nextOut = {}
		for _, head in ipairs(out) do
			for _, a in ipairs(alternatives) do
				nextOut[#nextOut + 1] = head .. a
			end
		end
		out = nextOut
	end
	return out
end

-- Built on first use: a nomination whose vote ended long ago never needs it.
local nameSets
local function sets()
	if not nameSets then
		nameSets = {}
		for kind, patterns in pairs(TEMPLATES) do
			local set = {}
			for _, pattern in ipairs(patterns) do
				for _, name in ipairs(expand(pattern)) do
					set[name] = true
				end
			end
			nameSets[kind] = set
		end
	end
	return nameSets
end

-- What a template name means here: 'support', 'oppose', 'neutral',
-- 'comment' or nil. On a delisting {{Delist}} takes the place of support and
-- {{Keep}} that of oppose, as FPCBot's DelistCandidate counts them, and a
-- {{Support}} there is no vote at all.
local function classify(name, delist)
	local s = sets()
	if delist then
		if s.delist[name] then return 'support' end
		if s.keep[name] then return 'oppose' end
	else
		if s.support[name] then return 'support' end
		if s.oppose[name] then return 'oppose' end
	end
	if s.neutral[name] then return 'neutral' end
	if s.comment[name] then return 'comment' end
	return nil
end

local function kindWord(kind, delist)
	if delist then
		if kind == 'support' then return 'delist' end
		if kind == 'oppose' then return 'keep' end
	end
	return kind
end

-- A Lua pattern for a word in either case, for HTML tag names.
local function anyCase(word)
	return (word:gsub('%a', function (c)
		return '[' .. c:lower() .. c:upper() .. ']'
	end))
end

local function lines(text)
	return (text .. '\n'):gmatch('(.-)\n')
end

-- Days since 1970-01-01 for a date of the proleptic Gregorian calendar, and
-- back (H. Hinnant's algorithms). os.time() with a table reads it as the
-- server's local time; this does not depend on where the code runs.
local function daysFromCivil(y, m, d)
	if m <= 2 then y = y - 1 end
	local era = math.floor(y / 400)
	local yoe = y - era * 400
	local mp = (m + 9) % 12
	local doy = math.floor((153 * mp + 2) / 5) + d - 1
	local doe = yoe * 365 + math.floor(yoe / 4) - math.floor(yoe / 100) + doy
	return era * 146097 + doe - 719468
end

local function civilFromDays(z)
	z = z + 719468
	local era = math.floor(z / 146097)
	local doe = z - era * 146097
	local yoe = math.floor((doe - math.floor(doe / 1460) + math.floor(doe / 36524)
		- math.floor(doe / 146096)) / 365)
	local doy = doe - (365 * yoe + math.floor(yoe / 4) - math.floor(yoe / 100))
	local mp = math.floor((5 * doy + 2) / 153)
	local d = doy - math.floor((153 * mp + 2) / 5) + 1
	local m = mp < 10 and mp + 3 or mp - 9
	local y = yoe + era * 400
	if m <= 2 then y = y + 1 end
	return y, m, d
end

local function utcTime(y, mo, d, h, mi)
	return daysFromCivil(y, mo, d) * DAY + h * 3600 + mi * 60
end

-- As ~~~~ writes it: 13:43, 3 December 2026.
local function formatTime(t)
	local days = math.floor(t / DAY)
	local secs = t - days * DAY
	local y, m, d = civilFromDays(days)
	return string.format('%02d:%02d, %d %s %d', math.floor(secs / 3600),
		math.floor((secs % 3600) / 60), d, MONTH_NAMES[m], y)
end

--------------------------------------------------------------------------------
-- What FPCBot does not read (fpc.py, filter_content)
--------------------------------------------------------------------------------

local STRIPPED_TAGS = { s = true, strike = true, del = true, nowiki = true }

-- <s>, <strike>, <del> and <nowiki> with all they hold, up to the first
-- closing tag of the same name, as strip_tags() does. <nowiki/> and
-- <nowiki /> close themselves and hold nothing: FPCBot would read the second
-- as an opening tag, but it only ever stands between two characters.
local function stripTags(text)
	local out, pos = {}, 1
	while true do
		local a, b, name, attrs = text:find('<(%a+)([^<>]*)>', pos)
		if not a then break end
		local tag = name:lower()
		local closeA, closeB
		if STRIPPED_TAGS[tag] and (attrs == '' or attrs:find('^%s')) and not attrs:find('/%s*$') then
			closeA, closeB = text:find('</' .. anyCase(tag) .. '%s*>', b + 1)
		end
		if closeA then
			out[#out + 1] = text:sub(pos, a - 1)
			pos = closeB + 1
		else
			out[#out + 1] = text:sub(pos, b)
			pos = b + 1
		end
	end
	out[#out + 1] = text:sub(pos)
	return table.concat(out)
end

-- Where a template ends, nested ones included, counting from just after its
-- name as FPCBot's find_template_pos() does. nil when it does not end.
local function templateEnd(text, from)
	local level, cp = 0, from
	while true do
		local ns = text:find('{{', cp, true)
		local ne = text:find('}}', cp, true)
		if not ne then return nil end
		if not ns or ne < ns then
			if level == 0 then return ne + 1 end
			level = level - 1
			cp = ne + 2
		else
			level = level + 1
			cp = ns + 2
		end
	end
end

local function stripStrikethrough(text)
	local pos = 1
	while true do
		local a, b = text:find('{{%s*[Ss]trikethrough%s*[|{}]', pos)
		if not a then break end
		local stop = templateEnd(text, b)
		if not stop then break end
		text = text:sub(1, a - 1) .. text:sub(stop + 1)
		pos = a
	end
	return text
end

local function earliest(text, patterns, pos)
	local bestA, bestB
	for _, pattern in ipairs(patterns) do
		local a, b = text:find(pattern, pos)
		if a and (not bestA or a < bestA) then
			bestA, bestB = a, b
		end
	end
	return bestA, bestB
end

-- An image note or a collapse box, from its opening template to its closing
-- one, as FPCBot's non-greedy patterns take them. Image notes hold the
-- comments people leave on the picture, signed, so the first signature of a
-- nomination can be a note's: "Tools 66.jpg" (December 2026) has a note by
-- another user above the nominator's line.
local function stripBlocks(text, starts, ends, untilClose)
	local pos = 1
	while true do
		local a, b = earliest(text, starts, pos)
		if not a then break end
		local headClose = text:find('}}', b + 1, true)
		if not headClose then break end
		local c, d = earliest(text, ends, headClose + 2)
		if not c then break end
		local stop = d
		if untilClose then
			local e = text:find('}}', d + 1, true)
			if not e then break end
			stop = e + 1
		end
		text = text:sub(1, a - 1) .. text:sub(stop + 1)
		pos = a
	end
	return text
end

function p._filter(text)
	text = text:gsub('<!%-%-.-%-%->', '')
	text = stripTags(text)
	text = stripStrikethrough(text)
	text = stripBlocks(text, { '{{%s*[Ii]mageNote%s*|' }, { '{{%s*[iI]mageNoteEnd' }, true)
	text = stripBlocks(text,
		{ '{{%s*[Cc]ollapse[ _]top%s*|', '{{%s*[Cc]ot%s*|' },
		{ '{{%s*[Cc]ollapse[ _]bottom%s*}}', '{{%s*[Cc]ob%s*}}' }, false)
	return text
end

--------------------------------------------------------------------------------
-- Templates, signatures and dates
--------------------------------------------------------------------------------

-- The next template on a line from `init`: its start and its name. Like
-- FPCBot's vote regexes it has to close on the line, and the name ends at a
-- pipe or at the closing braces.
local function nextTemplate(s, init)
	local a = s:find('{{', init, true)
	while a do
		local raw, after = s:match('^([^{}|\n]*)()', a + 2)
		local c = s:sub(after, after)
		if c == '|' or (c == '}' and s:sub(after + 1, after + 1) == '}') then
			local name = mw.text.trim(raw)
			if name ~= '' and s:find('}}', after, true) then
				return a, name
			end
		end
		a = s:find('{{', a + 2, true)
	end
	return nil
end

local function canonUser(name)
	if not name then return nil end
	local s = name:gsub('_', ' ')
	s = s:gsub('%s+', ' ')
	s = mw.text.trim(s)
	if s == '' then return nil end
	return mw.ustring.upper(mw.ustring.sub(s, 1, 1)) .. mw.ustring.sub(s, 2)
end

-- The user a link target names, for User:, User talk: and
-- Special:Contributions/ links, or nil.
local function userFromTarget(inner)
	local target = inner:match('^([^|]*)')
	-- Entities are decoded in a link target, as MediaWiki decodes them:
	-- -donald- signs [[User:&#45;donald-|...]], and without this the name
	-- stops at the # and is read as the account "&" (September 2026).
	target = mw.text.decode(target, true)
	target = target:gsub('^%s*:?%s*', '')
	local rest = target:match('^[Uu][Ss][Ee][Rr][ _][Tt][Aa][Ll][Kk]%s*[:/]%s*(.*)$')
		or target:match('^[Uu][Ss][Ee][Rr]%s*[:/]%s*(.*)$')
		or target:match('^[Ss][Pp][Ee][Cc][Ii][Aa][Ll][ _]?:?[ _]?[Cc][Oo][Nn][Tt][Rr][Ii][Bb][Uu][Tt][Ii][Oo][Nn][Ss]%s*[:/]%s*(.*)$')
	if not rest then return nil end
	rest = mw.text.trim(rest)
	-- ArionStar signs [[:User:{{PAGENAME:ArionStar}}|...]].
	local wrapped = rest:match('^{{%s*[Pp][Aa][Gg][Ee][Nn][Aa][Mm][Ee]%s*:%s*(.-)%s*}}$')
		or rest:match('^{{%s*[Uu][Cc][Ff][Ii][Rr][Ss][Tt]%s*:%s*(.-)%s*}}$')
		or rest:match('^{{%s*[Ll][Cc]%s*:%s*(.-)%s*}}$')
		or rest:match('^{{%s*[Uu][Cc]%s*:%s*(.-)%s*}}$')
	if wrapped then rest = wrapped end
	-- A subpage or an anchor is not part of the name, and neither is a colon
	-- left at the end: Lmbuga signed [[User:Lmbuga:|Lmbuga]] in December 2026.
	rest = rest:gsub('[#/].*$', '')
	rest = rest:gsub(':+%s*$', '')
	return canonUser(rest)
end

local DATE = '(%d%d?):(%d%d),%s+(%d%d?)%s+(%a+)%s+(%d%d%d%d)'
local STAMP = DATE .. '%s*%(UTC%)'

local function stampTime(h, mi, d, monthName, y)
	local mo = MONTHS[monthName]
	if not mo then return nil end
	return utcTime(tonumber(y), mo, tonumber(d), tonumber(h), tonumber(mi))
end

-- Every signature date on a line, in order.
local function stamps(line)
	local out, pos = {}, 1
	while true do
		local a, b, h, mi, d, mon, y = line:find(STAMP, pos)
		if not a then break end
		local t = stampTime(h, mi, d, mon, y)
		if t then out[#out + 1] = { at = a, stop = b, time = t } end
		pos = b + 1
	end
	return out
end

-- {{Unsigned}} and its family: somebody else's note of who wrote a comment
-- left without a signature, and when. {{Unsigned}} and {{UnsignedIP}} give
-- the user first; {{Unsigned2}}, {{Unsigned3}}, {{Unsigned4}},
-- {{UnsignedIP2}} and {{UnsignedIP4}} give the date first. FPCBot counts such
-- a vote, so it is read as signed: Tuxyso's support on "Large skipper
-- (Ochlodes sylvanus)" in November 2026 was closed with {{Unsigned}}.
local function unsignedTemplates(line)
	local out, pos = {}, 1
	while true do
		local a, b, middle, params = line:find('{{%s*[Uu]nsigned([^|{}]-)%s*|([^{}]*)}}', pos)
		if not a then break end
		pos = b + 1
		local digit = middle:match('^[ _%-]?[Ii][Pp]([234]?)$') or middle:match('^([234]?)$')
		if digit then
			-- A pipe inside a link is not a parameter separator.
			local guarded = params:gsub('%[%[[^%]]*%]%]', function (link)
				return (link:gsub('|', '\1'))
			end)
			local named, positional = {}, {}
			for part in (guarded .. '|'):gmatch('([^|]*)|') do
				part = part:gsub('\1', '|')
				local k, v = part:match('^%s*(%d+)%s*=(.*)$')
				if k then
					named[tonumber(k)] = mw.text.trim(v)
				else
					positional[#positional + 1] = mw.text.trim(part)
				end
			end
			local function arg(i)
				return named[i] or positional[i] or ''
			end
			local dateFirst = digit ~= ''
			local who = arg(dateFirst and 2 or 1)
			local user
			local inner = who:match('^%[%[([^%]]*)')
			if inner then
				user = userFromTarget(inner)
			else
				user = canonUser((who:gsub('^%s*[Uu][Ss][Ee][Rr]%s*:', '')))
			end
			if user then
				local h, mi, d, mon, y = arg(dateFirst and 1 or 2):match(DATE)
				out[#out + 1] = {
					user = user,
					at = a,
					finish = b + 1,
					time = h and stampTime(h, mi, d, mon, y) or nil,
				}
			end
		end
	end
	return out
end

-- The user links of a line and the {{Unsigned}} notes, in the order they end.
local function userLinks(line)
	local out, pos = {}, 1
	while true do
		local a = line:find('[[', pos, true)
		if not a then break end
		local b = line:find(']]', a + 2, true)
		if not b then break end
		local user = userFromTarget(line:sub(a + 2, b - 1))
		if user then
			out[#out + 1] = { user = user, start = a, finish = b + 2 }
		end
		pos = b + 2
	end
	for _, u in ipairs(unsignedTemplates(line)) do
		out[#out + 1] = { user = u.user, start = u.at, finish = u.finish }
	end
	table.sort(out, function (x, y) return x.finish < y.finish end)
	return out
end

-- Whether `rest` holds only what can follow the user link of a signature:
-- markup, punctuation, a talk link, nothing a person wrote.
local function isSignatureTail(rest)
	local s, n = rest, 1
	while n > 0 do
		s, n = s:gsub('{{[^{}]*}}', '')
	end
	s = s:gsub('%[%[[^%[%]]*%]%]', '')
	s = s:gsub('<[^>]*>', '')
	s = s:gsub("''+", '')
	s = s:gsub('&%a+;', '')
	s = s:gsub('&#%d+;', '')
	-- Richard Bartz separated his signature with &#x95; (European hornet, 2009).
	s = s:gsub('&#[xX]%x+;', '')
	s = mw.ustring.gsub(s, "[%s%.,;:!%?%(%)%[%]|%*~\"'’•·–—%-]+", '')
	return mw.ustring.len(s) <= 2
end

-- Who signed a line, or nil. The last user link when only a signature
-- follows it, otherwise the last one standing just before a date, as in
-- "--[[User:A|A]] 10:00, 1 January 2026 (UTC) see also [[User:B|B]]". A link
-- followed by more of somebody's sentence is a mention, not a signature: an
-- unsigned {{Keep}} on the Valmy Battle delisting (2013) ended "by [[User:Tomer
-- T|Tomer T]], only file description needs to be corrected."
function p._signer(line)
	local links = userLinks(line)
	if #links == 0 then return nil end
	local last = links[#links]
	local dates = stamps(line)
	local lastDate = dates[#dates]
	if isSignatureTail(line:sub(last.finish)) then
		-- Unless a dated signature stands before it with words in between:
		-- then the link at the end is somebody named after signing.
		local mention = lastDate and lastDate.stop < last.start
			and not isSignatureTail(line:sub(lastDate.stop + 1, last.start - 1))
		if not mention then return last.user end
	end
	for i = #links, 1, -1 do
		for _, st in ipairs(dates) do
			if st.at >= links[i].finish then
				if isSignatureTail(line:sub(links[i].finish, st.at - 1)) then
					return links[i].user
				end
				break
			end
		end
	end
	return nil
end

-- When a line was signed: its last date, since a quoted date can come
-- earlier in the comment, or the date of an {{Unsigned}} after it.
function p._signedAt(line)
	local dates = stamps(line)
	local last = dates[#dates]
	local after
	for _, u in ipairs(unsignedTemplates(line)) do
		if u.time and (not last or u.at > last.at) then after = u end
	end
	if after then return after.time end
	return last and last.time or nil
end

local function isIp(name)
	return name:find('^%d+%.%d+%.%d+%.%d+$') ~= nil
		or (name:find(':', 1, true) ~= nil and name:find('^[%x:]+$') ~= nil)
end

-- Temporary accounts, as MediaWiki names them: ~2025-12345-67.
local function isTemporary(name)
	return name:find('^~%d%d%d%d%-') ~= nil
end

--------------------------------------------------------------------------------
-- Votes
--------------------------------------------------------------------------------

-- Where the votes on one line begin. A vote sometimes lands straight after
-- the date of the one above: on "Himmeltindan from Smoerdalskammen (3).jpg"
-- (November 2026) one edit pasted a support twice, once on its own line and
-- once after the "(UTC)" of the support above.
local function voteSegments(line)
	local segments, from, pos = {}, 1, 1
	while true do
		local a, b = line:find('%(UTC%)%s*', pos)
		if not a or b >= #line then break end
		if line:find('^[%*#:]+%s*{{', b + 1) then
			segments[#segments + 1] = line:sub(from, b)
			from = b + 1
		end
		pos = b + 1
	end
	segments[#segments + 1] = line:sub(from)
	return segments
end

-- The votes in a segment of a line: every vote template in it, wherever it
-- stands, because that is what FPCBot's count_votes() counts. What this
-- module counts then differs from FPCBot's count only by the problems it
-- names. A support inside a comment is a vote for FPCBot and for the
-- closers: the nominator of "Кеклики.jpg/2" (September 2026) supported in
-- the middle of a {{Comment}} line, and the reviewed count has it. So is an
-- FPX that was contested, which stays as "{{FPX contested|reason
-- --signature}}", an oppose of its author with no bullet before it.
local function readVotes(segment, delist)
	local out, pos = {}, 1
	local s = mw.text.trim(segment)
	local signer, time, read = nil, nil, false
	while true do
		local a, name = nextTemplate(s, pos)
		if not a then break end
		local kind = classify(name, delist)
		if kind and kind ~= 'comment' then
			if not read then
				signer, time, read = p._signer(s), p._signedAt(s), true
			end
			out[#out + 1] = { kind = kind, signer = signer, time = time, text = s }
		end
		pos = a + 2
	end
	return out
end

local function isHeading(line)
	return line:find('^=+[^=].-=+%s*$') ~= nil or line:find('^=+.-[^=]=+%s*$') ~= nil
end

-- Every vote of a nomination, in page order, with the section it is in: 0
-- for the nominated picture, 1 and up for the alternatives under their own
-- headings.
function p._votes(filtered, delist)
	local votes, headings = {}, 0
	for line in lines(filtered) do
		if isHeading(line) then
			headings = headings + 1
		else
			for _, segment in ipairs(voteSegments(line)) do
				for _, v in ipairs(readVotes(segment, delist)) do
					v.section = math.max(headings - 1, 0)
					votes[#votes + 1] = v
				end
			end
		end
	end
	return votes, math.max(headings, 1)
end

-- What FPCBot's count_votes() finds: every vote template on the page, each
-- one, wherever it is.
local function botCounts(filtered, delist)
	local c = { support = 0, oppose = 0, neutral = 0 }
	for line in lines(filtered) do
		local pos = 1
		while true do
			local a, name = nextTemplate(line, pos)
			if not a then break end
			local kind = classify(name, delist)
			if kind and kind ~= 'comment' then c[kind] = c[kind] + 1 end
			pos = a + 2
		end
	end
	return c
end

-- FPCBot's was_cancelled(): the first {{Withdraw}}, {{FPX}} or {{FPD}}.
local function cancellation(filtered)
	local s = sets()
	for line in lines(filtered) do
		local pos = 1
		while true do
			local a, name = nextTemplate(line, pos)
			if not a then break end
			if s.withdrawn[name] then return 'withdrawn' end
			if s.fpx[name] then return 'FPXed' end
			if s.fpd[name] then return 'FPDed' end
			pos = a + 2
		end
	end
	return nil
end

-- The results template, once FPCBot has counted: the numbers in it and
-- whether it features the picture, or delists it. The reviewed one when there
-- is one; a struck result is gone with the filter.
local function resultOf(filtered, delist)
	local base = delist and 'FPC%-delist%-results%-' or 'FPC%-results%-'
	for _, state in ipairs({ 'reviewed', 'unreviewed' }) do
		local a, b = filtered:find('{{%s*' .. base .. state .. '%s*|')
		if a then
			local body = filtered:sub(a, templateEnd(filtered, b) or #filtered)
			local function number(key)
				return tonumber(body:match('|%s*' .. key .. '%s*=%s*(%d+)') or '')
			end
			local result = {
				support = number(delist and 'delist' or 'support'),
				oppose = number(delist and 'keep' or 'oppose'),
			}
			local said = body:match('|%s*' .. (delist and 'delisted' or 'featured') .. '%s*=%s*(%a+)')
			if said then
				result.passed = said:lower() == 'yes'
			end
			return result
		end
	end
	return nil
end

-- The featuring and delisting rules: at least seven supports (or delist
-- votes), and at least twice as many as the opposes (or keep votes). FPCBot's
-- is_passed() tests the same.
local function passes(c)
	return c.support >= 7 and c.support >= 2 * c.oppose
end

local function scoreText(c, delist)
	if delist then
		return c.support .. ' delist to ' .. c.oppose .. ' keep'
	end
	return c.support .. ' to ' .. c.oppose
end

-- FPCBot's is_just_thumbnail(): a |thumb, or a size of 150px or less.
local function isThumbnail(link)
	if link:find('|%s*thumb%f[^%w_]') then return true end
	local bar = link:find('|', 1, true)
	if bar then
		local size = link:match('(%d+)%s*px', bar)
		if size and tonumber(size) <= 150 then return true end
	end
	return false
end

-- FPCBot's image_count(), which tells it whether a nomination has
-- alternatives, and so whether the rules of the 5th day apply.
local function imageCount(filtered)
	local n, pos = 0, 1
	while true do
		local a = filtered:find('[[', pos, true)
		if not a then break end
		local head = filtered:sub(a + 2, a + 7)
		if head:find('^[Ff]ile:') or head:find('^[Ii]mage:') then
			local close = filtered:find(']]', a + 2, true)
			if not close then break end
			local link = filtered:sub(a, close + 1)
			if not link:find('\n', 1, true) and not isThumbnail(link) then
				n = n + 1
			end
			pos = close + 2
		else
			pos = a + 2
		end
	end
	return n
end

-- The nominator: the last user link before the first signature date. It is
-- the same person as FPCBot's nominator (the creator of the page) on all
-- fifty-three nominations of the list of 10 December 2026, once image notes
-- are left out.
local function nominatorOf(filtered)
	local a = filtered:find(STAMP)
	if not a then return nil end
	local before = filtered:sub(1, a - 1)
	local lineStart = before:match('.*()\n')
	before = lineStart and before:sub(lineStart + 1) or before
	local links = userLinks(before)
	if #links == 0 then return nil end
	return links[#links].user
end

local function firstStampTime(filtered)
	local _, _, h, mi, d, mon, y = filtered:find(STAMP)
	return h and stampTime(h, mi, d, mon, y) or nil
end

local function labelOf(title)
	local sub = title:gsub('^[^/]*/', '')
	local prefix = ''
	if sub:find('^[Rr]emoval%s*/') then
		prefix = 'Delist: '
		sub = sub:gsub('^[Rr]emoval%s*/%s*', '')
	end
	if sub:find('^[Ss]et%s*/') then
		prefix = prefix .. 'Set: '
		sub = sub:gsub('^[Ss]et%s*/%s*', '')
	end
	sub = sub:gsub('^[Ff][Ii][Ll][Ee]%s*:%s*', '')
	sub = sub:gsub('^[Ii][Mm][Aa][Gg][Ee]%s*:%s*', '')
	local base, n = sub:match('^(.*)/(%d+)$')
	if base then sub = base .. ' (' .. n .. ')' end
	return prefix .. sub
end

--------------------------------------------------------------------------------
-- The checks of one nomination
--------------------------------------------------------------------------------

local function userLink(name)
	if isIp(name) then
		return '[[Special:Contributions/' .. name .. '|' .. name .. ']]'
	end
	return '[[User:' .. name .. '|' .. name .. ']]'
end

local function excerpt(text)
	local s = text:gsub('^[%*#:%s]+', '')
	if mw.ustring.len(s) > 60 then
		s = mw.ustring.sub(s, 1, 57) .. '...'
	end
	return '<code>' .. mw.text.nowiki(s) .. '</code>'
end

function p._check(title, text, now)
	local delist = title:find('/[Rr]emoval%s*/') ~= nil
	local filtered = p._filter(text)
	local nom = {
		title = title,
		label = labelOf(title),
		delist = delist,
		set = title:find('/%s*[Ss]et%s*/') ~= nil,
		nominator = nominatorOf(filtered),
		problems = {},
	}
	-- The end of the vote is what {{FPVotingPeriodFlag}} holds: the number
	-- every voter sees as "Voting period ends on". It is nine days after the
	-- creation of the page to the second on all but one of the nominations of
	-- 10 December 2026, where it is 76 minutes earlier, as the nominator's
	-- own signature is.
	local epoch = tonumber(filtered:match('{{%s*FPVotingPeriodFlag%s*|%s*(%d+)%s*}}') or '')
	if epoch then
		nom.epoch = epoch
		nom.deadline = epoch
		nom.start = epoch - VOTING_DAYS * DAY
	else
		nom.start = firstStampTime(filtered)
		nom.deadline = nom.start and nom.start + VOTING_DAYS * DAY or nil
	end

	local votes, sections = p._votes(filtered, delist)
	nom.sections = sections
	nom.bot = botCounts(filtered, delist)
	nom.cancelled = cancellation(filtered)
	nom.reviewed = filtered:find('{{%s*FPC%-results%-reviewed') ~= nil
		or filtered:find('{{%s*FPC%-delist%-results%-reviewed') ~= nil
	nom.counted = filtered:find('{{%s*FPC%-results%-unreviewed') ~= nil
		or filtered:find('{{%s*FPC%-delist%-results%-unreviewed') ~= nil

	local fifthDay = nom.start and now - nom.start >= FIFTH_DAY * DAY
		and imageCount(filtered) <= 1
		and (nom.bot.support <= 1 or (nom.bot.support >= 10 and nom.bot.oppose == 0))
	if nom.reviewed then
		nom.status = 'reviewed'
	elseif nom.counted then
		nom.status = 'counted'
	elseif nom.cancelled then
		nom.status = nom.cancelled
	elseif nom.deadline and now >= nom.deadline then
		nom.status = 'ended'
	elseif fifthDay then
		nom.status = 'fifth day'
	else
		nom.status = 'active'
	end

	local problems = nom.problems
	local voteWord = function (v) return kindWord(v.kind, delist) end

	for _, v in ipairs(votes) do
		if not v.signer then
			problems[#problems + 1] = 'A ' .. voteWord(v) .. ' vote has no signature on its line ('
				.. excerpt(v.text) .. '). The page history shows who added it, and '
				.. '{{tl|Unsigned}} can sign it for them.'
		elseif isIp(v.signer) then
			v.invalid = true
			problems[#problems + 1] = 'The ' .. voteWord(v) .. ' vote of ' .. userLink(v.signer)
				.. ': only registered contributors can vote.'
		elseif isTemporary(v.signer) then
			v.invalid = true
			problems[#problems + 1] = 'The ' .. voteWord(v) .. ' vote of the temporary account '
				.. userLink(v.signer) .. ': only registered contributors can vote.'
		end
		if nom.deadline and v.time and v.time > nom.deadline then
			v.late = true
			problems[#problems + 1] = 'The ' .. voteWord(v) .. ' vote of '
				.. (v.signer and userLink(v.signer) or 'an unsigned voter') .. ' was cast at '
				.. formatTime(v.time) .. ', after the end of the voting period ('
				.. formatTime(nom.deadline) .. ' UTC), so it does not count.'
		end
	end

	-- One vote per person in a nomination, or in each of its alternatives.
	local bySigner, order = {}, {}
	for _, v in ipairs(votes) do
		if v.signer then
			local key = v.section .. '\1' .. v.signer
			if not bySigner[key] then
				bySigner[key] = {}
				order[#order + 1] = key
			end
			table.insert(bySigner[key], v)
		end
	end
	for _, key in ipairs(order) do
		local list = bySigner[key]
		if #list > 1 then
			local parts = {}
			for _, v in ipairs(list) do
				parts[#parts + 1] = voteWord(v) .. (v.time and (' (' .. formatTime(v.time) .. ')') or '')
			end
			local where = ''
			if sections > 1 then
				where = list[1].section == 0 and ' on the nominated picture' or
					(' on alternative ' .. list[1].section)
			end
			problems[#problems + 1] = userLink(list[1].signer) .. ' has ' .. #list
				.. ' votes that FPCBot counts' .. where .. ': ' .. table.concat(parts, ', ')
				.. '. One vote per person counts, so the ones that no longer stand '
				.. 'should be struck, or written without the template.'
		end
	end

	-- Rule 9: an {{FPX}} only stands when nobody but the nominator supports.
	if nom.cancelled == 'FPXed' then
		local others, seen = {}, {}
		for _, v in ipairs(votes) do
			if v.kind == 'support' and v.signer and v.signer ~= nom.nominator
				and not v.invalid and not seen[v.signer] then
				seen[v.signer] = true
				others[#others + 1] = userLink(v.signer)
			end
		end
		if #others > 0 then
			problems[#problems + 1] = 'This nomination has an {{tl|FPX}}, but it also has supports '
				.. 'from people other than the nominator (' .. table.concat(others, ', ')
				.. '). The ' .. RULES_LINK .. ' let an FPX close a nomination only when there are none.'
		end
	end

	-- What the nomination stands at once these votes are set aside: per
	-- section, the last valid vote of each person.
	nom.counts = {}
	for s = 1, sections do
		nom.counts[s] = { support = 0, oppose = 0, neutral = 0 }
	end
	local counted = {}
	for i = #votes, 1, -1 do
		local v = votes[i]
		if v.signer and not v.invalid and not v.late then
			local key = v.section .. '\1' .. v.signer
			if not counted[key] then
				counted[key] = true
				local c = nom.counts[v.section + 1]
				if c then c[v.kind] = c[v.kind] + 1 end
			end
		end
	end

	-- Once the vote is over: does the result, the one in the results template
	-- or the one FPCBot is going to write, follow from the votes that count?
	-- Not on nominations with alternatives, which a person counts and closes,
	-- nor on withdrawn, FPXed or FPDed ones, which are never featured whatever
	-- the votes: "Great Height of Giza Pyramids.jpg" (September 2026) was
	-- withdrawn at 12 to 3. A nomination of October 2026 was featured with 7 to
	-- 1, and one of the seven supports came after the end.
	if sections == 1 and not nom.cancelled
		and (nom.status == 'ended' or nom.status == 'counted' or nom.status == 'reviewed') then
		local valid = nom.counts[1]
		local result = resultOf(filtered, delist)
		local said, claim
		local done = delist and 'delisted' or 'featured'
		if result then
			said = result.passed
			if said == nil and result.support and result.oppose then
				said = passes(result)
			end
			if said ~= nil then
				claim = 'The result of this nomination says the picture is ' .. (said and '' or 'not ') .. done
			end
		else
			said = passes(nom.bot)
			claim = 'FPCBot is going to count ' .. scoreText(nom.bot, delist) .. ', so the picture would '
				.. (said and '' or 'not ') .. 'be ' .. done
		end
		if said ~= nil and said ~= passes(valid) then
			local rule = delist
				and 'Delisting needs at least 7 delist votes, and at least twice as many delist votes as keep votes.'
				or 'A featured picture needs at least 7 supports, and at least twice as many supports as opposes.'
			table.insert(problems, 1, claim .. ', but with only the votes that count it is '
				.. scoreText(valid, delist) .. (said and ', which is not enough. ' or ', which is enough. ') .. rule)
		end
	end
	return nom
end

-- Rule 11, and the same two for delistings: in each nominator's active
-- nominations, the ones after the two oldest are over the limit.
local function activeLimit(noms)
	local groups, keys = {}, {}
	for _, nom in ipairs(noms) do
		if nom.status == 'active' and nom.nominator then
			local key = nom.nominator .. (nom.delist and '\1delist' or '\1regular')
			if not groups[key] then
				groups[key] = {}
				keys[#keys + 1] = key
			end
			table.insert(groups[key], nom)
		end
	end
	local over = {}
	for _, key in ipairs(keys) do
		local list = groups[key]
		if #list > ACTIVE_CAP then
			table.sort(list, function (a, b)
				if (a.start or 0) ~= (b.start or 0) then return (a.start or 0) < (b.start or 0) end
				return a.title < b.title
			end)
			local older = {}
			for i = 1, ACTIVE_CAP do
				older[#older + 1] = '[[' .. list[i].title .. '|' .. list[i].label .. ']]'
			end
			local what = list[1].delist and 'active delisting nominations' or 'active nominations'
			for i = ACTIVE_CAP + 1, #list do
				over[list[i].title] = userLink(list[1].nominator) .. ' has ' .. #list .. ' ' .. what
					.. ', and only two at a time are allowed (' .. RULES_LINK .. '). This one came after '
					.. table.concat(older, ' and ') .. ', so it is over the limit.'
			end
		end
	end
	return over
end

-- Open: on the list for its vote or its count, not withdrawn, FPXed or
-- FPDed, and not reviewed yet.
local OPEN = { active = true, ['fifth day'] = true, ended = true, counted = true }

-- The picture of a nomination, as one key for all the nominations of the
-- same file: no prefix, no "/2", spaces for underscores, the first letter in
-- capitals as in a page name. A set has none.
local function pictureKey(nom)
	if nom.set then return nil end
	local sub = nom.title:gsub('^[^/]*/', '')
	local kind = 'nomination'
	if sub:find('^[Rr]emoval%s*/') then
		kind = 'delisting'
		sub = sub:gsub('^[Rr]emoval%s*/%s*', '')
	end
	sub = sub:gsub('^[Ff][Ii][Ll][Ee]%s*:%s*', ''):gsub('^[Ii][Mm][Aa][Gg][Ee]%s*:%s*', '')
	sub = mw.text.trim((sub:gsub('/%d+$', ''):gsub('[_%s]+', ' ')))
	if sub == '' then return nil end
	return kind .. ':' .. mw.ustring.upper(mw.ustring.sub(sub, 1, 1)) .. mw.ustring.sub(sub, 2)
end

-- The same picture in two open nominations: each one after the first gets a
-- line that names the first. "Common Baron butterfly on red mesh bag at Fort
-- Kochi, Kerala 2026-09-07 (cropped).jpg" was nominated a second time ten
-- hours after the first, in November 2026, and closed with an FPX.
local function repeats(noms)
	local byKey, keys = {}, {}
	for _, nom in ipairs(noms) do
		local key = OPEN[nom.status] and pictureKey(nom)
		if key then
			if not byKey[key] then
				byKey[key] = {}
				keys[#keys + 1] = key
			end
			table.insert(byKey[key], nom)
		end
	end
	local out = {}
	for _, key in ipairs(keys) do
		local list = byKey[key]
		if #list > 1 then
			table.sort(list, function (a, b)
				if (a.start or 0) ~= (b.start or 0) then return (a.start or 0) < (b.start or 0) end
				return a.title < b.title
			end)
			for i = 2, #list do
				out[list[i].title] = 'The same picture is also in [[' .. list[1].title .. '|'
					.. list[1].label .. ']], a nomination that is still open.'
			end
		end
	end
	return out
end

--------------------------------------------------------------------------------
-- The candidate list
--------------------------------------------------------------------------------

-- The nominations a list transcludes, read as FPCBot's find_candidates()
-- reads them: comments left out, section transclusions ignored, a renamed
-- nomination followed to its new name. A monthly log, given to the report,
-- is read the same way.
local function listedNominations(listPage)
	local list = mw.title.new(listPage or CANDIDATE_LIST)
	local text = list and list:getContent() or ''
	text = text:gsub('<!%-%-.-%-%->', '')
	local out, seen = {}, {}
	for name in text:gmatch('{{%s*(Commons:Featured[ _]picture[ _]candidates%s*/[^\n}]-)%s*}}') do
		if not name:find('#', 1, true) then
			local t = mw.title.new(name)
			local content = t and t:getContent()
			local target = content and content:match('^%s*#[Rr][Ee][Dd][Ii][Rr][Ee][Cc][Tt]%s*:?%s*%[%[([^%]|]+)')
			if target then
				t = mw.title.new(target)
				content = t and t:getContent()
			end
			if t and content and not seen[t.prefixedText] then
				seen[t.prefixedText] = true
				out[#out + 1] = { title = t.prefixedText, text = content }
			end
		end
	end
	return out
end

-- Only what the boxes and the report show, in tables made for mw.loadData.
local function export(nom)
	local counts = {}
	for i, c in ipairs(nom.counts) do
		counts[i] = { support = c.support, oppose = c.oppose, neutral = c.neutral }
	end
	local problems = {}
	for i, text in ipairs(nom.problems) do problems[i] = text end
	return {
		title = nom.title,
		label = nom.label,
		delist = nom.delist,
		set = nom.set,
		nominator = nom.nominator,
		start = nom.start,
		deadline = nom.deadline,
		epoch = nom.epoch,
		status = nom.status,
		sections = nom.sections,
		bot = { support = nom.bot.support, oppose = nom.bot.oppose, neutral = nom.bot.neutral },
		counts = counts,
		problems = problems,
		problemCount = #problems,
	}
end

-- Everything about the list, worked out once per page view: Module:FPC
-- checks/index returns this to mw.loadData, which keeps it for every
-- nomination on the page.
function p._buildIndex(now, listPage)
	now = now or os.time()
	local noms = {}
	for _, item in ipairs(listedNominations(listPage)) do
		noms[#noms + 1] = p._check(item.title, item.text, now)
	end
	local over = activeLimit(noms)
	local again = repeats(noms)
	local index = { built = now, count = #noms, noms = {}, byEpoch = {}, byTitle = {} }
	for i, nom in ipairs(noms) do
		if again[nom.title] then
			table.insert(nom.problems, 1, again[nom.title])
		end
		if over[nom.title] then
			table.insert(nom.problems, 1, over[nom.title])
		end
		index.noms[i] = export(nom)
		index.byTitle[nom.title] = i
		if nom.epoch then
			local key = tostring(nom.epoch)
			-- Two nominations ending in the same second could not be told apart.
			index.byEpoch[key] = index.byEpoch[key] and 0 or i
		end
	end
	return index
end

-- A nomination that is not on the list, checked against the ones that are:
-- the page of a new nomination before it is listed, for instance.
local function checkAlone(title, text, index, now)
	local nom = p._check(title, text, now)
	local noms = { nom }
	for _, other in ipairs(index.noms) do
		if other.title ~= title then
			noms[#noms + 1] = other
		end
	end
	local again = repeats(noms)
	if again[title] then
		table.insert(nom.problems, 1, again[title])
	end
	local over = activeLimit(noms)
	if over[title] then
		table.insert(nom.problems, 1, over[title])
	end
	return export(nom)
end

p._checkAlone = checkAlone
p._utcTime = utcTime
p._formatTime = formatTime

local function loadIndex(direct, listPage)
	if direct or listPage then
		return p._buildIndex(nil, listPage)
	end
	local ok, index = pcall(mw.loadData, INDEX_MODULE)
	if ok then return index end
	return nil
end

--------------------------------------------------------------------------------
-- Output
--------------------------------------------------------------------------------

local function box(nom)
	if not nom or (nom.problemCount or 0) == 0 then return '' end
	local root = mw.html.create('div')
		:addClass('fpc-checks')
		:css('margin', '0.4em 0')
		:css('padding', '0.3em 0.8em')
		-- Codex tokens, so the box follows the dark theme; the colours after
		-- the commas are for skins without them.
		:css('border-left', '4px solid var(--border-color-warning, #ab7f2a)')
		:css('background-color', 'var(--background-color-warning-subtle, #fef6e7)')
		:css('color', 'var(--color-base, #202122)')
		:css('font-size', '90%')
	root:tag('div')
		:wikitext("'''Voting rules check''' <small>(automatic, [[Module:FPC checks|about it]])</small>")
	local list = root:tag('ul'):css('margin', '0.2em 0 0.2em 1.6em')
	for _, text in ipairs(nom.problems) do
		list:tag('li'):wikitext(text)
	end
	return tostring(root)
end

local function isLivePage(title)
	-- Logs show closed nominations, and other namespaces only copy them.
	return title.namespace == 4 and not title.text:find('/Log/', 1, true)
end

-- A nomination's own page, as opposed to the FPC page, its translations and
-- the candidate list, which show every nomination.
local function isNominationPage(title)
	local t = title.text
	return t:find('^Featured picture candidates/[Ff][Ii][Ll][Ee]%s*:') ~= nil
		or t:find('^Featured picture candidates/[Ii][Mm][Aa][Gg][Ee]%s*:') ~= nil
		or t:find('^Featured picture candidates/[Ss]et/') ~= nil
		or t:find('^Featured picture candidates/[Rr]emoval/') ~= nil
end

local function flag(frame)
	local epoch = tonumber(mw.text.trim(frame.args[1] or ''))
	if not epoch then return '' end
	local now = os.time()
	if now > epoch + SHOW_DAYS_AFTER_END * DAY then return '' end
	local current = mw.title.getCurrentTitle()
	if not isLivePage(current) then return '' end
	-- On a nomination's own page only that page is read, and the box has the
	-- checks of its votes. Reading the list there would make every nomination
	-- page depend on all the others, and a vote on one would have all of them
	-- parsed again. The limit of two nominations shows on the FPC page, where
	-- every nomination is.
	if isNominationPage(current) then
		local text = current:getContent()
		local own = text and tonumber(p._filter(text):match('{{%s*FPVotingPeriodFlag%s*|%s*(%d+)%s*}}') or '')
		if own ~= epoch then return '' end
		return box(export(p._check(current.prefixedText, text, now)))
	end
	local index = loadIndex(frame.args.direct == 'yes')
	if not index or not index.byEpoch then return '' end
	local i = index.byEpoch[tostring(epoch)]
	if i and i > 0 then
		return box(index.noms[i])
	end
	return ''
end

-- {{#invoke:FPC checks|flag|<end of voting>}} from {{FPVotingPeriodFlag}}.
-- A mistake here must never show as a script error on every nomination of
-- the FPC page, so it shows nothing instead; the report page, which is not
-- protected this way, is where a mistake shows.
function p.flag(frame)
	local ok, out = pcall(flag, frame)
	if ok then return out end
	return ''
end

-- {{#invoke:FPC checks|nomination|<page>}}: any nomination, listed or not.
function p.nomination(frame)
	local name = mw.text.trim(frame.args[1] or '')
	local title = name ~= '' and mw.title.new(name) or mw.title.getCurrentTitle()
	local text = title and title:getContent()
	if not text then
		return '<span class="error">No such page: ' .. mw.text.nowiki(name) .. '</span>'
	end
	local index = loadIndex(frame.args.direct == 'yes') or { noms = {} }
	local nom = checkAlone(title.prefixedText, text, index, os.time())
	local out = box(nom)
	if out == '' then
		return "''No problems found in [[" .. title.prefixedText .. "]].''"
	end
	return out
end

local STATUS_TEXT = {
	active = 'voting',
	ended = 'vote ended, waiting for FPCBot',
	['fifth day'] = 'closed by the 5th day rule, waiting for FPCBot',
	counted = 'counted, waiting for review',
	reviewed = 'reviewed',
	withdrawn = 'withdrawn',
	FPXed = 'FPX',
	FPDed = 'FPD',
}

local function countText(c, delist)
	if delist then
		return c.support .. ' delist, ' .. c.oppose .. ' keep, ' .. c.neutral .. ' neutral'
	end
	return c.support .. ' support, ' .. c.oppose .. ' oppose, ' .. c.neutral .. ' neutral'
end

-- {{#invoke:FPC checks|report}}: every nomination on the list.
-- |list=Commons:Featured picture candidates/Log/November 2026-1 reads a log
-- instead, to look back at closed nominations; |problems=only leaves out the
-- nominations with nothing to look at.
function p.report(frame)
	local listPage = mw.text.trim(frame.args.list or '')
	local index = loadIndex(frame.args.direct == 'yes', listPage ~= '' and listPage or nil)
	if not index then
		return '<span class="error">Module:FPC checks/index could not be loaded.</span>'
	end
	if index.failed then
		return '<span class="error">The candidate list could not be read: '
			.. mw.text.nowiki(index.failed) .. '</span>'
	end
	local onlyProblems = frame.args.problems == 'only'
	local out = {}
	local withProblems = 0
	for _, nom in ipairs(index.noms) do
		if nom.problemCount > 0 then withProblems = withProblems + 1 end
	end
	local source = listPage ~= '' and ('[[' .. listPage .. ']]')
		or ('the [[' .. CANDIDATE_LIST .. '|candidate list]]')
	out[#out + 1] = string.format(
		'Read at %s UTC: %d nominations on %s, %d with something to look at.',
		formatTime(index.built), index.count, source, withProblems)

	local tbl = mw.html.create('table'):addClass('wikitable sortable')
	local head = tbl:tag('tr')
	head:tag('th'):wikitext('Nomination')
	head:tag('th'):wikitext('Nominator')
	head:tag('th'):wikitext('Voting ends (UTC)')
	head:tag('th'):wikitext('Status')
	head:tag('th'):wikitext('FPCBot reads')
	head:tag('th'):wikitext('One valid vote per person')
	head:tag('th'):addClass('unsortable'):wikitext('To look at')
	for _, nom in ipairs(index.noms) do
		if not onlyProblems or nom.problemCount > 0 then
			local row = tbl:tag('tr')
			row:tag('td'):wikitext('[[' .. nom.title .. '|' .. nom.label .. ']]')
			row:tag('td'):wikitext(nom.nominator and userLink(nom.nominator) or '?')
			row:tag('td')
				:attr('data-sort-value', nom.deadline or 0)
				:wikitext(nom.deadline and formatTime(nom.deadline) or '?')
			row:tag('td'):wikitext(STATUS_TEXT[nom.status] or nom.status)
			row:tag('td'):wikitext(countText(nom.bot, nom.delist))
			local counts = {}
			for s, c in ipairs(nom.counts) do
				local label = ''
				if nom.sections > 1 then
					label = (s == 1 and 'nominated: ' or ('alternative ' .. (s - 1) .. ': '))
				end
				counts[#counts + 1] = label .. countText(c, nom.delist)
			end
			row:tag('td'):wikitext(table.concat(counts, '<br>'))
			local cell = row:tag('td')
			if nom.problemCount > 0 then
				local list = cell:tag('ul'):css('margin', '0 0 0 1.2em')
				for _, text in ipairs(nom.problems) do
					list:tag('li'):wikitext(text)
				end
			end
		end
	end
	out[#out + 1] = tostring(tbl)
	out[#out + 1] = "''Not checked here: the 10 days and 100 edits of rule 4 (a module cannot see "
		.. "contributions), votes of blocked or locked accounts, and votes added after a "
		.. "nomination was closed by the 5th day rule.''"
	return table.concat(out, '\n\n')
end

return p
