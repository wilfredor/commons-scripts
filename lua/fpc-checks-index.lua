-- Module:FPC checks/index
--
-- What Module:FPC checks knows about the nominations on the candidate list,
-- worked out once per page view. Every nomination on the FPC page asks for
-- it through mw.loadData, which runs this module once and keeps the result
-- for the rest of the page, instead of reading the whole list once per
-- nomination.
--
-- A failure is returned as data rather than raised: mw.loadData does not
-- keep an error, so a raised one would rebuild the whole list for every
-- nomination of the page and use up its time for scripts.

local ok, index = pcall(function ()
	return require('Module:FPC checks')._buildIndex()
end)
if ok then
	return index
end
return { failed = tostring(index), built = 0, count = 0, noms = {}, byEpoch = {}, byTitle = {} }
