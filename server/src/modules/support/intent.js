// One-nearest-neighbour text classification. The model can choose which
// verified facts to emphasize, but never supplies order data or free text.
const samples = {
  status: ['where is my order', 'track delivery', 'order status', 'where is the rider', 'has it been picked up'],
  delay: ['why is it late', 'why is my order delayed', 'what is the delay', 'taking so long', 'still waiting'],
  eta: ['when will my order arrive', 'estimated arrival', 'how many minutes left', 'eta', 'how much longer'],
};

function terms(text) {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  return new Set(words.filter(word => !['is', 'the', 'it', 'my', 'a', 'order'].includes(word)));
}

const examples = Object.entries(samples).flatMap(([intent, phrases]) =>
  phrases.map(phrase => ({ intent, words: terms(phrase) })),
);

export function classifyQuestion(question) {
  const query = terms(question);
  let best = 0;
  let result = 'status';
  for (const { intent, words } of examples) {
    let matches = 0;
    for (const word of words) if (query.has(word)) matches += 1;
    if (!matches) continue;
    const similarity = matches / Math.sqrt(query.size * words.size);
    if (similarity > best) {
      result = intent;
      best = similarity;
    }
  }
  return result;
}
