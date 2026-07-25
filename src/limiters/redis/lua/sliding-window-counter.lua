-- KEYS[1] = hash holding {ws = windowStart, c = currentCount, p = previousCount}
-- ARGV[1] = now (ms)
-- ARGV[2] = window length (ms)
-- ARGV[3] = limit

-- Atomically rolls the window (if needed), computes the weighted estimate,
-- and increments the counter only if that estimate is under the limit —
-- all in one round trip. Splitting "read state, compute, decide, write" as
-- separate commands would let concurrent callers all read the same
-- pre-increment state, all compute an estimate under the limit, and all
-- write an increment, over-admitting past `limit`.
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])

local windowStart = math.floor(now / windowMs) * windowMs

local data = redis.call("HMGET", key, "ws", "c", "p")
local ws = tonumber(data[1])
local count = tonumber(data[2]) or 0
local prev = tonumber(data[3]) or 0

if ws == nil then
  ws = windowStart
  count = 0
  prev = 0
elseif ws ~= windowStart then
  if windowStart - ws == windowMs then
    prev = count
  else
    prev = 0
  end
  ws = windowStart
  count = 0
end

local elapsedFraction = (now - windowStart) / windowMs
local estimateBefore = prev * (1 - elapsedFraction) + count

local allowed = 0
if estimateBefore < limit then
  allowed = 1
  count = count + 1
end

redis.call("HSET", key, "ws", ws, "c", count, "p", prev)
redis.call("PEXPIRE", key, windowMs * 2)

return {allowed, count, prev, ws}
