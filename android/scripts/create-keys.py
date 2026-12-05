#!/usr/bin/env python3
"""Create debug.keystore, release.jks and signing.properties in .toolchain/keys (0600). Never overwrites."""
import os, pathlib, secrets, subprocess, sys

root = pathlib.Path(__file__).resolve().parents[1]
tool = pathlib.Path(os.environ.get('GORA_TOOLCHAIN') or (root / '.toolchain'))
if not tool.is_dir():
    common = subprocess.check_output(['git', '-C', str(root), 'rev-parse', '--git-common-dir']).decode().strip()
    tool = (root / common).resolve().parent / '.toolchain'
java = pathlib.Path(os.environ.get('JAVA_HOME') or tool / 'jdk')
keytool = str(java / 'bin' / 'keytool')
keys = tool / 'keys'
keys.mkdir(parents=True, exist_ok=True)
keys.chmod(0o700)
debug, release, props = keys / 'debug.keystore', keys / 'release.jks', keys / 'signing.properties'
if props.exists() or release.exists() or debug.exists():
    sys.exit('Keys already exist in %s; refusing to overwrite.' % keys)


def gen(path, alias, storepass, keypass, size, dname, validity):
    env = {**os.environ, 'GORA_STOREPASS': storepass, 'GORA_KEYPASS': keypass}
    subprocess.run([keytool, '-genkeypair', '-keystore', str(path), '-storetype', 'PKCS12',
                    '-storepass:env', 'GORA_STOREPASS', '-keypass:env', 'GORA_KEYPASS', '-alias', alias,
                    '-keyalg', 'RSA', '-keysize', str(size), '-validity', str(validity), '-dname', dname, '-noprompt'],
                   env=env, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    path.chmod(0o600)


gen(debug, 'androiddebugkey', 'android', 'android', 2048, 'CN=Android Debug,O=Android,C=US', 10000)
pw = secrets.token_hex(32)
gen(release, 'gora-release', pw, pw, 4096, 'CN=Gora Mobile,OU=Private Android,O=Gora', 10000)
props.write_text('storeFile=%s\nstorePassword=%s\nkeyAlias=gora-release\nkeyPassword=%s\n' % (release, pw, pw))
props.chmod(0o600)
print('Created debug.keystore, release.jks, signing.properties in %s (back them up; not in git).' % keys)
