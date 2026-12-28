외부 라이브러리를 그대로 담은 폴더. 직접 고치지 않는다.

- `three.js`: three 0.188.0 (MIT)과 로더를 한 파일로 묶은 것. `three.entry.js`를 `npm i three@0.188.0 esbuild` 한 폴더에 두고
  `npx esbuild three.entry.js --bundle --minify --format=esm --legal-comments=eof --outfile=three.js` 로 만든다.
  묶기 전에 `loaders/usd/USDComposer.js`에서 세 가지를 고쳤다.
  1. 면마다 하나씩 적힌 법선(`interpolation = "uniform"`)을 꼭짓점마다로 풀기. 고치지 않으면 각진 면의 명암이 깨진다.
  2. 텍스처 캐시 키에 반복·회전·이동 값을 넣기. 고치지 않으면 같은 그림을 쓰는 재질끼리 반복 횟수가 섞인다.
  3. (USD) BlendShape를 모프 타깃으로 읽기, `loaders/FBXLoader.js`에서 저장된 표정 값(DeformPercent)을 `geometry.userData.morphWeights`에 남기기.
- `fzstd.js`: fzstd 0.1.1 (MIT, Arjun Barrett). 블렌더 3.0 이상의 압축 파일용.
- `draco/`, `basis/`: three 0.188.0에 든 압축 해제기 (Apache 2.0). 압축된 .glb를 열 때만 내려받는다.
