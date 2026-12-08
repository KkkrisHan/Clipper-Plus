const { execSync } = require('child_process');
const path = require('path');

const projectRoot = path.join(__dirname, '..');

try {
	execSync('rm -rf node_modules/defuddle && npm install', { 
		stdio: 'inherit',
		cwd: projectRoot
	});
} catch (error) {
	console.error('Failed to update defuddle:', error);
	process.exit(1);
} 