// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* Throwaway RSA keys for the tests only (1024 bits, e = 3), made once on a PC. They are not the database's and sign
 * nothing but the fake car's pages. Fixed, so the tests run on the MGU's node 8, which cannot generate keys. */
const KEYS = {
    bdcNcd: {
        modulus_hex:
            'cd17f1da1e59ef4597b1b7068e90bf2a57a5745386ba056e53ab54d2e18acd3481c13048dcaeff8633f1dcee5f4c8728' +
            'c47df18a2826519497fac57657bca684935040a85e1a20be1a956ec5c4869d9566bb3b82d89d111c4adafb3a996f09a9' +
            '15493a52393753e530a33eaae9f0b707a6250232d0b38521b8fdc82ce4fa9289',
        private_exponent_hex:
            '88baa13c143bf4d90fcbcf59b4607f718fc3a2e259d158f437c78de1ebb1de23012b7585e874aa5977f6934994ddaf70' +
            '82fea106c56ee10dbaa72e4ee5286f01d9b050ed7c090cb6b97e49d5de0f805f7f33289c3a3e301690a485db3ad111bd' +
            '755d0d979fd6f8c525099336c893a15c8bad5a36cfbdf26f5251e7b881b6b48b'
    },
    bdcL3: {
        modulus_hex:
            'a5837e4f5f4d6fe89f318ae6cd6166731482f70f2afc97aee3b5de6fcb879a4a0009e51bf18dc143ee5f23dd61167159' +
            '9d5380cabec57cb3ddd5c4a22030a152cda6349564af3498bd1cae78eaccfe73918c9fa28e4452921b102455da825429' +
            '225fff5ff87024b666cac4f8ccb443afcf42c33b1656764b1be8c940827e426b',
        private_exponent_hex:
            '6e57a98a3f88f545bf765c99de40eef76301fa0a1ca8651f42793ef5325a66dc000698bd4bb3d62d4994c293960ef63b' +
            'be37ab31d483a877e9392dc16acb163620e9216da9b206cb244bc878fb3043e72bb60d0471582b4b13e8aef66d2e8194' +
            '21c1e62949a4afc73c742e590bf7c6918713ecdb5cc5976b751a6553e8013dbb'
    },
    huNcd: {
        modulus_hex:
            'a51a411e3946110223b1e5dcfc928dd55e23a9f09997a1b573a5104edc78659cc0e8323bd8b6bdf6c39c88e4813a5a4a' +
            'd86ff3378036b093299e2bbd55da721070460064a4027c2234e81532ff39fadf8514af961572601a50711e898b287002' +
            'fa244ee8c8ce7e0e893da22e41269d8ad6878f46c4bc3e61167ab88ffeeb7599',
        private_exponent_hex:
            '6e1180bed0d960ac17cbee93530c5e8e3ec2714b110fc123a26e0adf3da599132b4576d29079d3f9d7bdb0985626e6dc' +
            '904aa225002475b771141d28e3e6f6b48d9ff45cd5e6e23e5f01e77611e5ff5c93a582de0c6455181ebeb34da59d16c2' +
            'badf78fbbd3f5e73953c334e79af924938a49aa377f25649044fdc112b11b023'
    },
    huL3: {
        modulus_hex:
            'dc1ff0d99018ac46d45a5c154e42239181d5f38e305bca8d607730c0c98fdb882b9fd1913e75f81ecec0b993a9d0397d' +
            'b5aed07191ed38e26ff1d4d7936d61d4335c65b3104e6d1d6498ca4ccc9f7794be2621ecf2d9faa7ed76648cb338e449' +
            'acf8bd70c263e03f78fdb728d57aa0a6e64bdddabda05704d63ce75267a1fbf7',
        private_exponent_hex:
            '92bff5e6601072d9e2e6e80e342c17b6568ea25ecae7dc5e404f75d5dbb53d05726a8bb629a3fabf34807bb7c68ad0fe' +
            '791f35a10bf37b419ff68de50cf3968c3ad85b120541c98f9abe58c75969de6d3bb27eb09db2b576874fd4c34365c347' +
            'b7883be2c6b4837e313a75d30438958a0102e33d2c86a6e9f08c8f3a1f5d3d4b'
    },
    other: {
        modulus_hex:
            'c1639ba4dc108890921fc6bb243c2d2e14ce94f9860c27cdd540baf2ce2643725b91cdd1ec80b615ca1499eddaf21f81' +
            '17b48443d5a6012f4078942c07914f1e6d0a693f6f8cba19ed99c2dbeda4d6a269b7af1a4d6f1e185f6593170e645e9d' +
            'dae527f1eaf6ab83b60e4346d29b3a835d99c2ece2299807270aee732ab68c53',
        private_exponent_hex:
            '80ed126de80b05b5b6bfd9d218281e1eb889b8a6595d6fde8e2b274c896ed7a1926133e14855ceb9316311493ca16a56' +
            '0fcdad828e6eab74d5a5b81d5a60df68755b3160a7bd3bb4a1ebd56b476581c352065829b3e07e4538ccb243c4822ae2' +
            'a5cece5c286d50c97f07794195f34b21e99b5b7d67f84bd25a21a6ddaf9dd31b'
    },
};
/* A fresh copy of a key in the shape crypto.js and keys.json use (an NCD or an L3 key). */
function key(name, digest) {
    const k = KEYS[name];
    if (!k) throw new Error('no test key ' + name);
    return { digest: digest || 'sha256', public_exponent: 3, modulus_hex: k.modulus_hex, private_exponent_hex: k.private_exponent_hex };
}
module.exports = { key, NAMES: Object.keys(KEYS) };
