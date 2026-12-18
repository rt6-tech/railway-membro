// ulid.ts
const CROCKFORD_BASE32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function generateUlid(time: number = Date.now()): string {
  // 48-bit timestamp -> 10 chars
  let ts = time;
  let timeChars = "";
  for (let i = 0; i < 10; i++) {
    timeChars = CROCKFORD_BASE32[ts % 32] + timeChars;
    ts = Math.floor(ts / 32);
  }

  // 80-bit cryptographic randomness -> 16 chars
  const randomBytes = new Uint8Array(10);
  crypto.getRandomValues(randomBytes);

  let randChars = "";
  let buffer = 0;
  let bitsLeft = 0;
  for (const byte of randomBytes) {
    buffer = (buffer << 8) | byte;
    bitsLeft += 8;
    while (bitsLeft >= 5) {
      bitsLeft -= 5;
      randChars += CROCKFORD_BASE32[(buffer >> bitsLeft) & 31];
    }
  }

  return timeChars + randChars;
}