const fs = require('fs');
const path = require('path');

const packageJsonPath = path.join(__dirname, '..', 'package.json');
const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

packageJson.dependencies.defuddle = 'file:../defuddle';

fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, '\t') + '\n');

const { execSync } = require('child_process');
try {
	execSync('npm install', { stdio: 'inherit', cwd: path.join(__dirname, '..') });
} catch (error) {
	console.error('Failed to install dependencies:', error);
	process.exit(1);
} 