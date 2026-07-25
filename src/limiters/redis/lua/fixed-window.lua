-- KEYS[1] = per-window counter key (caller embeds the window bucket in it,
--           e.g. "fw:{key}:{windowStart}", so rollover is just a new key)
-- ARGV[1] = window length in ms, used for the key's TTL

-- Atomically increments the counter and, only on its first write, sets a
-- TTL so the key self-cleans after the window passes. Without this running
-- as one atomic script, a naive client would GET the count, decide locally
-- whether it's under the limit, then INCR — and under concurrent load,
-- many clients can all GET the same pre-increment count, all decide
-- "allowed", and all INCR, admitting far more than `limit` requests. See
-- src/limiters/naive/fixed-window-naive-redis.ts for that exact bug.
local count = redis.call("INCR", KEYS[1])
if count == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
return count
