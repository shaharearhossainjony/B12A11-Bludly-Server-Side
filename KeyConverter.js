const fs = require('fs');
const key = fs.readFileSync('./b12a11-bludly.json', 'utf8')
const base64 = Buffer.from(key).toString('base64')
console.log(base64)