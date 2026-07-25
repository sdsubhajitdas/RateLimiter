-- KEYS[1] = sorted set of admitted-request timestamps
-- ARGV[1] = now (ms)
-- ARGV[2] = window length (ms)
-- ARGV[3] = limit

-- Atomically evicts everything older than the trailing window, counts
-- what's left, and conditionally adds the new entry — all before any other
-- client's script can run. Without that atomicity, "evict, count, decide,
-- add" as separate round trips lets concurrent callers all count before
-- any of them add, so every one of them sees room and every one of them
-- adds, over-admitting past `limit`.
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local cutoff = now - windowMs

redis.call("ZREMRANGEBYSCORE", key, "-inf", "(" .. cutoff)
local count = redis.call("ZCARD", key)

local allowed = 0
if count < limit then
  -- member must be unique even when two requests land on the same
  -- millisecond, or ZADD would just update one member's score instead of
  -- adding a second entry, silently undercounting.
  local member = now .. "-" .. tostring(math.random())
  redis.call("ZADD", key, now, member)
  allowed = 1
  count = count + 1
end

redis.call("PEXPIRE", key, windowMs * 2)

local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")
local oldestScore = oldest[2] or now

return {allowed, count, tostring(oldestScore)}
