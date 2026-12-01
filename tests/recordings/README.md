Drop hand recordings (`hand-recording-*.json`, made with the playground's **Record** button) here.
`npm test` replays every file in this folder, and `npm run bench -- tests/recordings/<file>.json`
adds a column to the benchmark using the noise measured in that recording.

Recordings contain hand landmark coordinates only: no video or images.
