const path = require('path');
const config = require('../config');
const { CompactVectorStore } = require('../vectorStore');

const catalogPath = path.join(config.dataDir, 'catalog.json');
const vectorPath = path.join(config.dataDir, 'vectors.json');

const store = new CompactVectorStore(vectorPath);
const result = store.buildFromCatalog(catalogPath);

console.log(`Built vector store: ${result.count} vectors (${(result.bytes / 1024).toFixed(1)} KB) -> ${vectorPath}`);
