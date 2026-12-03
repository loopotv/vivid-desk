// Previz delle inquadrature. index.html le mostra in three.js: aprilo dal pannello File di VIVID Desk.
// Unità in metri, il prodotto sta nell'origine con la base a y = 0.
// Ogni inquadratura: name, duration (s), lens (mm, full frame), note, e
//   from/to: { pos: [x, y, z], target: [x, y, z] }  → carrello / push-in / pan
//   oppure orbit: { center, radius, height, fromDeg, toDeg } → giro attorno al prodotto
//   ease: 'inOut' (default) | 'linear' | 'out'

export const project = {
  title: 'Previz',
  aspect: '9:16', // 9:16 | 4:5 | 1:1 | 16:9
  product: {
    model: 'prodotto.glb', // se il file esiste in questa cartella viene usato; altrimenti la sagoma qui sotto
    shape: 'bottle', // bottle | jar | box
    height: 0.2,
    color: '#d8c3a5',
  },
  set: { backdrop: '#ece7df', key: 1.6, fill: 0.5, rim: 1.2 },
};

export const shots = [
  {
    name: 'Apertura',
    duration: 3,
    lens: 50,
    from: { pos: [0, 0.11, 1.0], target: [0, 0.1, 0] },
    to: { pos: [0, 0.11, 0.62], target: [0, 0.1, 0] },
    note: 'Push-in lento sul fronte, luce morbida da sinistra.',
  },
  {
    name: 'Orbita 3/4',
    duration: 4,
    lens: 35,
    orbit: { center: [0, 0.1, 0], radius: 0.55, height: 0.18, fromDeg: -45, toDeg: 35 },
    note: 'Giro di 80° per mostrare il volume.',
  },
  {
    name: 'Dettaglio tappo',
    duration: 2.5,
    lens: 85,
    from: { pos: [0.12, 0.24, 0.32], target: [0, 0.19, 0] },
    to: { pos: [0.04, 0.22, 0.26], target: [0, 0.19, 0] },
    ease: 'out',
    note: 'Macro sul dettaglio, fondo sfocato.',
  },
];
