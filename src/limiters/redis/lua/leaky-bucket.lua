-- KEYS[1] = hash holding {level, lastLeak}
-- ARGV[1] = now (ms)
-- ARGV[2] = capacity
-- ARGV[3] = leak rate (units/sec)

-- Mirror of token-bucket.lua: atomically leaks and (if allowed) fills one
-- unit in one round trip, for the same reason — a separate read/decide/
-- write would let concurrent callers all read the same pre-fill level and
-- all admit, over-admitting past `capacity`.
local key = KEYS[1]
local now = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local leakPerSec = tonumber(ARGV[3])

local data = redis.call("HMGET", key, "level", "lastLeak")
local level = tonumber(data[1])
local lastLeak = tonumber(data[2])

if level == nil then
  level = 0
  lastLeak = now
end

-- Same clock-skew guard as the token bucket: elapsed time clamps at 0 and
-- lastLeak only moves forward.
local elapsedSec = math.max(0, (now - lastLeak) / 1000)
level = math.max(0, level - elapsedSec * leakPerSec)
lastLeak = math.max(lastLeak, now)

local allowed = 0
if level + 1 <= capacity then
  allowed = 1
  level = level + 1
end

redis.call("HSET", key, "level", level, "lastLeak", lastLeak)
redis.call("EXPIRE", key, math.ceil(capacity / leakPerSec) * 2)

-- Returned as a string for the same reason as token-bucket.lua: Redis
-- would truncate a Lua number reply to an integer.
return {allowed, tostring(level)}
