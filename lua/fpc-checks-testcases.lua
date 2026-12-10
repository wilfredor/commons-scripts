-- Module:FPC checks/testcases
--
-- {{#invoke:FPC checks/testcases|run}} runs these and shows a table. Each test
-- is named after what it protects; most come from a nomination where the
-- reading went wrong once, in this module or in a script before it.

local p = {}
local m = require('Module:FPC checks')

local DAY = 86400
-- The end of the vote in the fixtures: 13:43:27, 12 December 2026 (UTC).
local END = 1797083007

local function sig(user, when)
	return '--[[User:' .. user .. '|' .. user .. ']] ([[User talk:' .. user .. '|talk]]) '
		.. when .. ' (UTC)'
end

local function nomination(body)
	return '=== [[:File:Test.jpg]] ===\n'
		.. '{{FPVotingPeriodFlag|' .. END .. '}}<small>Voting period ends on '
		.. 'Sat, 12 Dec 2026 13:43:27 (UTC)</small><br>\n'
		.. '[[File:Test.jpg|frameless]]\n'
		.. "*'''Gallery:''' [[Commons:Featured pictures/Objects#Tools]]\n"
		.. body
end

local function find(list, pattern)
	for _, text in ipairs(list) do
		if text:find(pattern) then return text end
	end
	return nil
end

local tests = {}
local function test(name, fn)
	tests[#tests + 1] = { name = name, fn = fn }
end

local function eq(actual, expected, what)
	if actual ~= expected then
		error((what or 'value') .. ': expected ' .. tostring(expected) .. ', got ' .. tostring(actual), 0)
	end
end

local function truthy(value, what)
	if not value then error((what or 'value') .. ' is missing', 0) end
end

--------------------------------------------------------------------------------

test('FPCBot names count, in either case of the first letter and with _ or space', function ()
	local text = '*{{Support}} a\n*{{support}} b\n*{{s}} c\n*{{Weak_support}} d\n*{{weak S}} e\n'
		.. '*{{За}} f\n*{{Oppose}} g\n*{{o}} h\n*{{Neutral}} i\n*{{Supporting}} j\n*{{Strong  support}} k\n'
	local votes = m._votes(text, false)
	eq(#votes, 9, 'votes read')
	eq(votes[6].kind, 'support', '{{За}}')
	eq(votes[8].kind, 'oppose', '{{o}}')
	eq(votes[9].kind, 'neutral', '{{Neutral}}')
end)

test('On a delisting, Delist and Keep are the votes and a Support is none', function ()
	local votes = m._votes('*{{Delist}} a\n*{{Keep}} b\n*{{Support}} c\n*{{Neutral}} d\n', true)
	eq(#votes, 3, 'votes read')
	eq(votes[1].kind, 'support', 'Delist')
	eq(votes[2].kind, 'oppose', 'Keep')
	eq(votes[3].kind, 'neutral', 'Neutral')
end)

test('What filter_content leaves out holds no votes', function ()
	local text = m._filter('*<s>{{Oppose}}</s> {{Support}} fixed\n'
		.. '<!-- *{{Oppose}} -->\n'
		.. '*{{Strikethrough|{{Oppose}} {{u|A}}}} gone\n'
		.. '{{ImageNote|id=1|x=1|y=1|w=1|h=1|dimx=9|dimy=9|style=2}}\n{{Oppose}} in a note\n{{ImageNoteEnd|id=1}}\n'
		.. '{{Collapse top|old}}\n*{{Oppose}} hidden\n{{Collapse bottom}}\n'
		.. '*{{Neutral}} two<nowiki/>words\n')
	eq(text:find('Oppose', 1, true), nil, 'an oppose left')
	truthy(text:find('{{Support}} fixed', 1, true), 'the live support')
	truthy(text:find('two<nowiki/>words', 1, true), 'a self-closing nowiki keeps its line')
end)

test('Signatures', function ()
	eq(m._signer('*{{Support}} ' .. sig('Foo', '12:00, 3 December 2026')), 'Foo', 'a plain signature')
	eq(m._signer('*{{s}} --[[:User:{{PAGENAME:ArionStar}}|★]] 12:00, 3 December 2026 (UTC)'),
		'ArionStar', '{{PAGENAME:}} inside the link')
	eq(m._signer('*{{s}} --[[User:Lmbuga:|Lmbuga]] 12:00, 3 December 2026 (UTC)'), 'Lmbuga',
		'a colon left at the end of the link')
	eq(m._signer('*{{s}} --[[user:lower case|x]] 12:00, 3 December 2026 (UTC)'), 'Lower case',
		'first letter as MediaWiki reads it')
	eq(m._signer('*{{Keep}} Just improper upload by [[User:Tomer T|Tomer T]], only file '
		.. 'description needs to be corrected.'), nil, 'a mention is not a signature')
	eq(m._signer('*{{s}} --[[User:A|A]] 10:00, 1 January 2026 (UTC) see also [[User:B|B]]'), 'A',
		'the link before the date, not a later mention')
	eq(m._signer('*{{Support}} nice {{Unsigned|Tuxyso|13:23, 8 November 2026}}'), 'Tuxyso',
		'{{Unsigned}}')
	eq(m._signer('*{{Support}} {{unsigned2|13:23, 8 November 2026|[[User:Pipe|Pipe]]}}'), 'Pipe',
		'{{Unsigned2}} with a link')
	eq(m._signer('*{{s}} --[[Special:Contributions/192.0.2.1|192.0.2.1]] 12:00, 3 December 2026 (UTC)'),
		'192.0.2.1', 'an IP')
	eq(m._signer('*{{s}} -- [[User:&#45;donald-|&#45;donald-]] ([[User talk:&#45;donald-|talk]]) '
		.. '07:00, 9 September 2026 (UTC)'), '-donald-', 'an entity in the name, not the account &')
end)

test('The date of a vote is its last one, or that of an {{Unsigned}} after it', function ()
	eq(m._signedAt('*{{s}} quoting 09:00, 1 January 2026 (UTC) ' .. sig('A', '10:30, 2 December 2026')),
		m._utcTime(2026, 12, 2, 10, 30), 'last date')
	eq(m._signedAt('*{{s}} {{Unsigned|A|13:23, 8 November 2026}}'), m._utcTime(2026, 11, 8, 13, 23),
		'{{Unsigned}} date')
	eq(m._utcTime(2026, 12, 12, 13, 43) + 27, END, 'Unix time')
	eq(m._formatTime(END), '13:43, 12 December 2026', 'formatted')
end)

test('Two votes on one line are two votes', function ()
	local votes = m._votes('*{{Support}} ' .. sig('A', '10:00, 4 December 2026')
		.. '*{{Support}} ' .. sig('B', '10:05, 4 December 2026'), false)
	eq(#votes, 2, 'votes')
	eq(votes[1].signer, 'A', 'first signer')
	eq(votes[2].signer, 'B', 'second signer')
end)

test('A vote inside a comment or a reply counts, as it does for FPCBot', function ()
	local votes = m._votes('*{{Comment}} I would {{support}} if it were sharper ' .. sig('A', '10:00, 4 December 2026') .. '\n'
		.. '*::Thanks, {{s}} now. ' .. sig('B', '11:00, 4 December 2026') .. '\n'
		.. '*{{Comment}} renominating after withdrawing it. Thus, my {{Support}} -- '
		.. '[[:User:{{PAGENAME:Красный}}|Красный]]{{#ifeq:{{lc:{{padleft:|5|Красный}}}}|user:|'
		.. '[[Category:Commons User template with namespace]]}}  20:22, 12 September 2026 (UTC)', false)
	eq(#votes, 3, 'votes')
	eq(votes[1].signer, 'A', 'inside a comment')
	eq(votes[2].signer, 'B', 'in a reply')
	eq(votes[3].signer, 'Красный', 'the nominator of Кеклики.jpg/2')
end)

test('A contested FPX is its author\'s oppose, with no bullet', function ()
	local votes = m._votes('{{FPX contested|strong tilt -- ' .. sig('George', '08:17, 7 December 2026') .. '}}', false)
	eq(#votes, 1, 'votes')
	eq(votes[1].kind, 'oppose', 'kind')
	eq(votes[1].signer, 'George', 'signer')
end)

test('A vote template in prose counts too, and has nobody\'s signature', function ()
	local votes = m._votes('Prose that mentions {{Support}} with no signature.', false)
	eq(#votes, 1, 'votes')
	eq(votes[1].signer, nil, 'signer')
end)

test('Alternatives have their own votes', function ()
	local votes, sections = m._votes('=== [[:File:Test.jpg]] ===\n*{{Support}} ' .. sig('A', '10:00, 4 December 2026') .. '\n'
		.. '==== Alternative ====\n*{{Oppose}} ' .. sig('A', '10:05, 4 December 2026'), false)
	eq(sections, 2, 'sections')
	eq(votes[1].section, 0, 'nominated picture')
	eq(votes[2].section, 1, 'alternative')
end)

local NOW = m._utcTime(2026, 12, 10, 0, 0)

test('One nomination: repeated, late, IP and unsigned votes', function ()
	local nom = m._check('Commons:Featured picture candidates/File:Test.jpg', nomination(
		'*{{Info}} My own work. ' .. sig('Nominator', '13:43, 3 December 2026') .. '\n'
		.. '*{{Support}} ' .. sig('Nominator', '13:43, 3 December 2026') .. '\n'
		.. '*{{Support}} Nice. ' .. sig('Alice', '14:00, 3 December 2026') .. '\n'
		.. '*{{Oppose}} Too dark. ' .. sig('Bob', '15:00, 3 December 2026') .. '\n'
		.. '*:{{Comment}} I {{s}} it now that it is lighter. ' .. sig('Bob', '16:00, 4 December 2026') .. '\n'
		.. '*<s>{{Oppose}}</s> {{Support}} fixed ' .. sig('Carol', '10:00, 5 December 2026') .. '\n'
		.. '*{{Support}} ' .. sig('Alice', '11:00, 6 December 2026') .. '\n'
		.. '*{{Support}} --[[Special:Contributions/192.0.2.1|192.0.2.1]] 12:00, 6 December 2026 (UTC)\n'
		.. '*{{Support}} great\n'
		.. '*{{Support}} ' .. sig('Dave', '14:00, 12 December 2026') .. '\n'), NOW)
	eq(nom.nominator, 'Nominator', 'nominator')
	eq(nom.status, 'active', 'status')
	eq(nom.deadline, END, 'end of the vote')
	eq(nom.bot.support, 8, 'FPCBot supports')
	eq(nom.bot.oppose, 1, 'FPCBot opposes')
	-- Nominator, Alice, Carol, and Bob, whose last vote is the support he gave
	-- in his comment; the IP, the unsigned and the late votes set aside.
	eq(nom.counts[1].support, 4, 'valid supports, one per person')
	eq(nom.counts[1].oppose, 0, 'valid opposes')
	truthy(find(nom.problems, 'Alice.-has 2 votes that FPCBot counts'), 'Alice voted twice')
	truthy(find(nom.problems, 'Bob.-has 2 votes.-oppose.-support'), 'Bob changed his vote without striking it')
	truthy(find(nom.problems, '192%.0%.2%.1.-only registered'), 'IP vote')
	truthy(find(nom.problems, '^A support vote has no signature'), 'unsigned vote')
	truthy(find(nom.problems, 'Dave.-after the end of the voting period'), 'late vote')
	eq(#nom.problems, 5, 'problems')
end)

test('A clean nomination has nothing to say', function ()
	local nom = m._check('Commons:Featured picture candidates/File:Test.jpg', nomination(
		'*{{Info}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'
		.. '*{{Support}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'
		.. '*{{Support}} ' .. sig('A', '14:43, 3 December 2026') .. '\n'
		.. '*{{Oppose}} ' .. sig('B', '14:44, 3 December 2026') .. '\n'
		.. '*:{{Comment}} why? ' .. sig('A', '14:45, 3 December 2026') .. '\n'), NOW)
	eq(#nom.problems, 0, 'problems')
end)

test('An image note signed by someone else does not make them the nominator', function ()
	local nom = m._check('Commons:Featured picture candidates/File:Tools 66.jpg', nomination(
		'{{ImageNote|id=1|x=1|y=1|w=1|h=1|dimx=9|dimy=9|style=2}}\nCrooked ' .. sig('Noter', '10:00, 5 December 2026')
		.. '\n{{ImageNoteEnd|id=1}}\n'
		.. '*{{Info}} My own work. ' .. sig('Wilfredor', '13:43, 3 December 2026') .. '\n'), NOW)
	eq(nom.nominator, 'Wilfredor', 'nominator')
end)

test('An FPX with supports from others does not stand', function ()
	local nom = m._check('Commons:Featured picture candidates/File:Test.jpg', nomination(
		'*{{Info}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'
		.. '*{{Support}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'
		.. '*{{FPX|not sharp ' .. sig('Critic', '14:00, 3 December 2026') .. '}}\n'
		.. '*{{Support}} ' .. sig('Fan', '15:00, 3 December 2026') .. '\n'), NOW)
	eq(nom.status, 'FPXed', 'status')
	truthy(find(nom.problems, 'FPX.-Fan'), 'FPX with a support')
end)

test('Status after the vote and when FPCBot has counted', function ()
	local body = '*{{Info}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'
		.. '*{{Support}} ' .. sig('A', '14:00, 3 December 2026') .. '\n'
		.. '*{{Support}} ' .. sig('B', '14:00, 3 December 2026') .. '\n'
	eq(m._check('Commons:Featured picture candidates/File:Test.jpg', nomination(body), END + 60).status,
		'ended', 'after the end')
	eq(m._check('Commons:Featured picture candidates/File:Test.jpg',
		nomination(body .. '{{FPC-results-unreviewed|support=2|oppose=0|neutral=0|featured=no}}'), END + 60).status,
		'counted', 'counted by FPCBot')
	eq(m._check('Commons:Featured picture candidates/File:Test.jpg',
		nomination('*{{Info}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'), NOW).status,
		'fifth day', 'hopeless after five days')
end)

test('A third active nomination is over the limit, a delisting has its own two', function ()
	local function listed(title, start, delist)
		return { title = title, label = title, nominator = 'N', status = 'active', start = start, delist = delist }
	end
	local index = { noms = {
		listed('Commons:Featured picture candidates/File:A.jpg', END - 9 * DAY - 2 * DAY),
		listed('Commons:Featured picture candidates/File:B.jpg', END - 9 * DAY - DAY),
		listed('Commons:Featured picture candidates/removal/File:D.jpg', END - 9 * DAY - DAY, true),
	} }
	local body = '*{{Info}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'
		.. '*{{Support}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'
		.. '*{{Support}} ' .. sig('A', '14:00, 3 December 2026') .. '\n'
		.. '*{{Support}} ' .. sig('B', '14:00, 3 December 2026') .. '\n'
	local third = m._checkAlone('Commons:Featured picture candidates/File:Test.jpg', nomination(body), index, NOW)
	truthy(find(third.problems, '3 active nominations.-over the limit'), 'over the limit')
	local delisting = m._checkAlone('Commons:Featured picture candidates/removal/File:E.jpg',
		nomination(body:gsub('Support', 'Delist')), index, NOW)
	eq(find(delisting.problems, 'over the limit'), nil, 'second delisting')
end)

-- Six supports in time, a seventh after the end, and one oppose: what a
-- nomination featured in October 2026 had.
local function sixAndALateOne(vote)
	local body = '*{{Info}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'
		.. '*{{' .. vote .. '}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'
	for i, who in ipairs({ 'A', 'B', 'C', 'D', 'E' }) do
		body = body .. '*{{' .. vote .. '}} ' .. sig(who, '1' .. i .. ':00, 5 December 2026') .. '\n'
	end
	return body .. '*{{Oppose}} ' .. sig('O', '10:00, 6 December 2026') .. '\n'
		.. '*{{' .. vote .. '}} ' .. sig('Late', '14:00, 12 December 2026') .. '\n'
end
local CLOSER = sig('Closer', '09:00, 14 December 2026')

test('A result that the votes that count do not give', function ()
	local text = nomination(sixAndALateOne('Support')
		.. '{{FPC-results-reviewed|support=7|oppose=1|neutral=0|featured=yes|gallery=Objects#Tools|sig=' .. CLOSER .. '}}')
	local nom = m._check('Commons:Featured picture candidates/File:Test.jpg', text, END + DAY)
	eq(nom.status, 'reviewed', 'status')
	eq(nom.counts[1].support, 6, 'valid supports')
	truthy(nom.problems[1]:find('^The result of this nomination says the picture is featured, but with only '
		.. 'the votes that count it is 6 to 1, which is not enough%.'), 'the result comes first')
	truthy(find(nom.problems, 'Late.-after the end of the voting period'), 'and the late vote')
end)

test('A count the reviewer already corrected, or a withdrawal, has nothing more to say', function ()
	local text = nomination(sixAndALateOne('Support')
		.. '{{FPC-results-reviewed|support=6|oppose=1|neutral=0|featured=no|sig=' .. CLOSER .. '}}')
	local nom = m._check('Commons:Featured picture candidates/File:Test.jpg', text, END + DAY)
	eq(find(nom.problems, 'result'), nil, 'no line about the result')
	eq(#nom.problems, 1, 'only the late vote')
	-- "Great Height of Giza Pyramids.jpg" (September 2026): withdrawn at 12 to
	-- 3, and so not featured.
	local body = '*{{Info}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'
	for i = 1, 8 do
		body = body .. '*{{Support}} ' .. sig('S' .. i, '10:0' .. i .. ', 5 December 2026') .. '\n'
	end
	body = body .. '*{{Withdraw}} ' .. sig('N', '10:00, 7 December 2026') .. '\n'
		.. '{{FPC-results-reviewed|support=8|oppose=0|neutral=0|featured=no|sig=' .. CLOSER .. '}}'
	local withdrawn = m._check('Commons:Featured picture candidates/File:Test.jpg', nomination(body), END + DAY)
	eq(withdrawn.cancelled, 'withdrawn', 'withdrawn')
	eq(#withdrawn.problems, 0, 'problems')
end)

test('Before FPCBot counts: the result it is going to write', function ()
	local nom = m._check('Commons:Featured picture candidates/File:Test.jpg', nomination(sixAndALateOne('Support')), END + 60)
	eq(nom.status, 'ended', 'status')
	truthy(find(nom.problems, '^FPCBot is going to count 7 to 1, so the picture would be featured, but with only '
		.. 'the votes that count it is 6 to 1'), 'what FPCBot will write')
	-- The other way round: an oppose given twice keeps a picture out.
	local body = '*{{Info}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'
	for i = 1, 9 do
		body = body .. '*{{Support}} ' .. sig('S' .. i, '10:0' .. i .. ', 5 December 2026') .. '\n'
	end
	for i = 1, 4 do
		body = body .. '*{{Oppose}} ' .. sig('O' .. i, '11:0' .. i .. ', 5 December 2026') .. '\n'
	end
	body = body .. '*{{Oppose}} still ' .. sig('O1', '12:00, 6 December 2026') .. '\n'
	local twice = m._check('Commons:Featured picture candidates/File:Test.jpg', nomination(body), END + 60)
	truthy(find(twice.problems, '^FPCBot is going to count 9 to 5, so the picture would not be featured, but '
		.. 'with only the votes that count it is 9 to 4, which is enough%.'), 'a repeated oppose')
end)

test('The result of a delisting, and none on a nomination with alternatives', function ()
	local text = nomination(sixAndALateOne('Delist'):gsub('{{Oppose}}', '{{Keep}}')
		.. '{{FPC-delist-results-reviewed|delist=7|keep=1|neutral=0|delisted=yes|sig=' .. CLOSER .. '}}')
	local nom = m._check('Commons:Featured picture candidates/removal/File:Test.jpg', text, END + DAY)
	truthy(find(nom.problems, '^The result of this nomination says the picture is delisted, but with only '
		.. 'the votes that count it is 6 delist to 1 keep'), 'delisting')
	local alternatives = nomination(sixAndALateOne('Support') .. '==== Alternative ====\n[[File:Test 2.jpg|frameless]]\n'
		.. '*{{Support}} ' .. sig('A', '10:00, 6 December 2026') .. '\n')
	local alt = m._check('Commons:Featured picture candidates/File:Test.jpg', alternatives, END + 60)
	eq(alt.sections, 2, 'two sections')
	eq(find(alt.problems, 'FPCBot is going to count'), nil, 'a person closes it')
end)

test('The same picture in two open nominations', function ()
	local index = { noms = {
		{ title = 'Commons:Featured picture candidates/File:Test.jpg', label = 'Test.jpg', nominator = 'N',
			status = 'active', start = END - 10 * DAY },
	} }
	local body = '*{{Info}} ' .. sig('N', '13:43, 3 December 2026') .. '\n'
		.. '*{{Support}} ' .. sig('A', '14:00, 3 December 2026') .. '\n'
		.. '*{{Support}} ' .. sig('B', '14:00, 3 December 2026') .. '\n'
	local again = m._checkAlone('Commons:Featured picture candidates/File:Test.jpg/2', nomination(body), index, NOW)
	truthy(find(again.problems, '^The same picture is also in %[%[Commons:Featured picture candidates/File:Test%.jpg|'),
		'second nomination')
	local other = m._checkAlone('Commons:Featured picture candidates/File:Test_2.jpg', nomination(body), index, NOW)
	eq(find(other.problems, 'same picture'), nil, 'another file')
	index.noms[1].status = 'reviewed'
	local later = m._checkAlone('Commons:Featured picture candidates/File:Test.jpg/2', nomination(body), index, NOW)
	eq(find(later.problems, 'same picture'), nil, 'the first one is closed')
end)

--------------------------------------------------------------------------------

function p.run(frame)
	local rows, failed = {}, 0
	for _, t in ipairs(tests) do
		local ok, err = pcall(t.fn)
		if not ok then failed = failed + 1 end
		rows[#rows + 1] = '|-\n| ' .. (ok and '<span style="color:#14866d">pass</span>'
			or '<span style="color:#d33">fail</span>') .. ' || ' .. t.name
			.. ' || ' .. (ok and '' or mw.text.nowiki(tostring(err)))
	end
	return string.format("'''%d of %d tests pass.'''\n", #tests - failed, #tests)
		.. '{| class="wikitable"\n! Result !! Test !! Detail\n' .. table.concat(rows, '\n') .. '\n|}'
end

return p
