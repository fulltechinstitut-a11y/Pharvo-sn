// Fonction Vercel : toutes les requêtes /api/* arrivent ici et sont confiées à l'API compilée
// (pnpm build → dist). Voir docs/deploiement-vercel.md.
module.exports = require('../dist/serverless.js').default;
