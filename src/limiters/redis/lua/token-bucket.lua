-- KEYS[1] = hash holding {tokens, lastRefill}
-- ARGV[1] = now (ms)
-- ARGV[2] = capacity
-- ARGV[3] = refill rate (tokens/sec)

-- Atomically refills and (if allowed) consumes a token in one round trip.
-- Without that atomicity, "read tokens, decide, write tokens-1" as
-- separate commands lets concurrent callers all read the same
-- pre-consumption balance, all decide there's a token available, and all
-- write a decrement, over-admitting past `capacity`.
local key = KEYS[1]
local now = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local refillPerSec = tonumber(ARGV[3])

local data = redis.call("HMGET", key, "tokens", "lastRefill")
local tokens = tonumber(data[1])
local lastRefill = tonumber(data[2])

if tokens == nil then
  tokens = capacity
  lastRefill = now
end

-- Clamp elapsed time at 0 and lastRefill at its stored value so a caller
-- with a clock running behind (a second "node" with clock skew) can never
-- rewind the bucket or mint tokens from negative elapsed time.
local elapsedSec = math.max(0, (now - lastRefill) / 1000)
tokens = math.min(capacity, tokens + elapsedSec * refillPerSec)
lastRefill = math.max(lastRefill, now)

local allowed = 0
if tokens >= 1 then
  allowed = 1
  tokens = tokens - 1
end

redis.call("HSET", key, "tokens", tokens, "lastRefill", lastRefill)
-- TTL sized so an idle key self-cleans once its bucket would be full
-- again anyway; this is memory hygiene, not part of the algorithm.
redis.call("EXPIRE", key, math.ceil(capacity / refillPerSec) * 2)

-- Returned as a string: Redis truncates a Lua number reply to an integer,
-- which would silently throw away the fractional token balance.
return {allowed, tostring(tokens)}
