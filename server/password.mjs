import { randomBytes, scryptSync } from 'node:crypto';
let input = '';
for await (const part of process.stdin) input += part;
const password = input.replace(/\r?\n$/, '');
if (password.length < 12) throw Error('Använd minst 12 tecken. Lösenordet läses från standard input.');
const salt = randomBytes(16).toString('hex');
console.log(salt + ':' + scryptSync(password, salt, 64).toString('hex'));
