// sets the version and repo name for a release
import { readFileSync, writeFileSync } from 'node:fs';

const { GITHUB_REPOSITORY: repo, TAG: tag = '' } = process.env;
if (!repo || !/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`Tags must look like v1.2.3, not "${tag}".`);
const edit = (file, change) => {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  change(data);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
};
const version = tag.slice(1);
edit('package.json', (p) => { p.version = version; });
edit('package-lock.json', (p) => { p.version = version; p.packages[''].version = version; });
edit('public/project.json', (p) => { p.repo = repo; });
console.log(`NightLatch ${version} from ${repo}`);
