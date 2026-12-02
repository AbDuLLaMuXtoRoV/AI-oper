// Tests the phone speech service in .env (SPEECH_PROVIDER): the AI voice says a sentence, and
// that audio is fed back to live recognition at phone speed. Uses a little of your speech quota.
//   npm run test:speech
import { config } from "../src/config.js";
import { speechProviderName, speechReady, startRecognizer, synthesize } from "../src/phone/speech.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
console.log(`Speech service: ${speechProviderName}`);
if (!speechReady()) {
  console.log("No key for it in .env. Add it and run again.");
  process.exit(1);
}

for (const sentence of ["Assalomu alaykum, men Labi hovuz yonidaman, aeroportga borishim kerak.", "Здравствуйте, мне нужно такси до вокзала, нас двое."]) {
  const started = Date.now();
  let pcm;
  try {
    pcm = await synthesize(sentence);
  } catch (err) {
    console.log(`FAIL  voice: ${err.message}`);
    process.exit(1);
  }
  console.log(`PASS  voice: ${(pcm.length / 16000).toFixed(1)} s of audio in ${Date.now() - started} ms  ("${sentence}")`);

  const heard = [];
  let error = null;
  const rec = startRecognizer({ onPartial: () => {}, onFinal: (text, lang) => heard.push(`${text} [${lang ?? "?"}]`), onError: (e) => (error = e) });
  await sleep(1500); // let the connection open
  const frame = 320; // 20 ms
  for (let i = 0; i < pcm.length; i += frame) {
    rec.write(pcm.subarray(i, i + frame));
    await sleep(20);
  }
  for (let i = 0; i < 100; i++) {
    rec.write(Buffer.alloc(frame)); // 2 s of silence, so the end of the sentence is noticed
    await sleep(20);
  }
  for (let i = 0; i < 30 && !heard.length && !error; i++) await sleep(100);
  rec.close();
  if (error) console.log(`FAIL  listening: ${error.message}`);
  else if (heard.length) console.log(`PASS  listening heard: ${heard.join(" | ")}`);
  else console.log("FAIL  listening: nothing recognized");
}
console.log(`(Languages in taxi.config.json: ${config.phone.languages.join(", ")})`);
process.exit(0);
