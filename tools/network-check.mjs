import {networkTrial} from '../test/network-fixture.mjs';
try{console.log(JSON.stringify(await networkTrial()));}
catch(e){console.error('A2A 本机自检未通过，请核对端口、运行时、Windows 用户和临时目录。');process.exitCode=1;}
