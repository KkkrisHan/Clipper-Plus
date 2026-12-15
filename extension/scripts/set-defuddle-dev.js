const { execSync } = require('child_process');
const path = require('path');

try {
	// Keep the production pin and avoid applying its patch to the linked checkout.
	execSync('npm install --no-save --ignore-scripts file:../defuddle', { stdio: 'inherit', cwd: path.join(__dirname, '..') });
} catch (error) {
	console.error('Failed to install dependencies:', error);
	process.exit(1);
}
