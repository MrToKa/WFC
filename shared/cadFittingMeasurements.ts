/** Terminal sections measured on pinned manufacturer STEP meshes in local mm.
 * Each center is the midpoint of the terminal face envelope on that plane.
 * Horizontal bend endpoints follow the same turning direction across brands.
 * WSTAR add-on tees have a complete profile at their branch only.
 * The arc centers were checked on the coaxial quarter-cylinder rail faces
 * of each pinned STEP solid. Miter vertices come from the midpoint of the
 * two diagonal rail midplanes. All three axes of each complete tee were
 * intersected against its STEP solids to verify an unobstructed centerline. */
type Terminal = readonly [id: 'start' | 'end' | 'branch', outward: '+x' | '-x' | '+y' | '-y' | '+z' | '-z', profile: string, x: number, y: number, z: number];
export type BendPath = readonly [kind: 'arc', centerX: number, centerZ: number] | readonly [kind: 'miter', firstCornerZ: number, lastCornerX: number];
type FittingMeasurement = {
  bendPath?: BendPath;
  kind: 'bend' | 'tee' | 'climb' | 'drop';
  sources: readonly (readonly [filename: string, sha256: string])[];
  terminals: readonly Terminal[];
};

export const measuredFittings: readonly FittingMeasurement[] = [
  { kind: 'bend', bendPath: ['arc', -800, -145], sources: [
    ['NDX_KLBG_60-203_F_MED_214.step', 'c4b8f1b7c693b4df7faaa66d6123cf97631c00a2cedc1b5bd8b1874098a6dffd'],
    ['NDX_KLBG_60-203_MED_214.step', '67bd6a3c7e37e5c73112a8a456fa284802c3e7378650c6b7e36b45f938d937cf'],
  ], terminals: [
    ['start', '+z', '60x200', 100, 30, 0],
    ['end', '-x', '60x200', -945, 30, -1045],
  ] },
  { kind: 'bend', bendPath: ['arc', -900, -145], sources: [
    ['NDX_KLBG_60-303_F_MED_214.step', 'cdecadd4ded3592aa02460339feb0250c6213ea0bb2024743142ea2ec5012964'],
    ['NDX_KLBG_60-303_MED_214.step', '966eba08f801d9282f66ae09914502eef8ff24415a274c78267ee98a37926ef2'],
  ], terminals: [
    ['start', '+z', '60x300', 150, 30, 0],
    ['end', '-x', '60x300', -1045, 30, -1195],
  ] },
  { kind: 'bend', bendPath: ['arc', -1000, -145], sources: [
    ['NDX_KLBG_60-403_F_MED_214.step', 'cfc626b56410b5bec539668ff4b7146a7756b55fb9c94e29d856ead5c559fb9b'],
    ['NDX_KLBG_60-403_MED_214.step', 'e9c5bc94177023184c369fee4744558932b7fcbdc9d8787acb1cf80707422883'],
  ], terminals: [
    ['start', '+z', '60x400', 200, 30, 0],
    ['end', '-x', '60x400', -1145, 30, -1345],
  ] },
  { kind: 'bend', bendPath: ['arc', -1100, -145], sources: [
    ['NDX_KLBG_60-503_F_MED_214.step', 'e7c78796b1bbdc8666b34e2398b5e1ebdeaf715b433302fd93fbf63bec206766'],
    ['NDX_KLBG_60-503_MED_214.step', '731cb658993ff40b9b34035bce41bcc187371542bce99742d3abbc254837dd0a'],
  ], terminals: [
    ['start', '+z', '60x500', 250, 30, 0],
    ['end', '-x', '60x500', -1245, 30, -1495],
  ] },
  { kind: 'bend', bendPath: ['arc', -1200, -145], sources: [
    ['NDX_KLBG_60-603_F_MED_214.step', 'e89a24f582e7602663580af34f658b5216b75bf45c986f26d39f3df43e03dde7'],
    ['NDX_KLBG_60-603_MED_214.step', '25b871e9b31c5877a713feb3ce46db4d4688b00081bf3c6d82235be03f8637bd'],
  ], terminals: [
    ['start', '+z', '60x600', 300, 30, 0],
    ['end', '-x', '60x600', -1345, 30, -1645],
  ] },
  { kind: 'bend', bendPath: ['arc', -500, -145], sources: [
    ['NDX_KLBK_60-203_F_MED_214.step', 'f186b39a1c7d7547e98774ebc44d37860762e77cc3727f1e02f4e567e42f2226'],
    ['NDX_KLBK_60-203_MED_214.step', '24423a48995613d2ccf4c5a652207b85be7950269f7da1c1b42a95ab0cba7e47'],
  ], terminals: [
    ['start', '+z', '60x200', 100, 30, 0],
    ['end', '-x', '60x200', -645, 30, -745],
  ] },
  { kind: 'bend', bendPath: ['arc', -500, -145], sources: [
    ['NDX_KLBK_60-303_F_MED_214.step', '5b12900040c6890531a4b435ce5044c81cd4d5667ca45a194f141b5f87a29548'],
    ['NDX_KLBK_60-303_MED_214.step', '7a5cf4947a9ea5fa213ceef84ba952fe2a9a63dee752f0c23a598320802c0014'],
  ], terminals: [
    ['start', '+z', '60x300', 150, 30, 0],
    ['end', '-x', '60x300', -645, 30, -795],
  ] },
  { kind: 'bend', bendPath: ['arc', -500, -145], sources: [
    ['NDX_KLBK_60-403_F_MED_214.step', '286eecef6252955dc2ae27fe254ae6057fc82951816a4cca08446b820a86a61c'],
    ['NDX_KLBK_60-403_MED_214.step', 'a79d21bbb2e33e4bd5e59a4977f2b9a99c98875dc96aa091085c07e6625aa468'],
  ], terminals: [
    ['start', '+z', '60x400', 200, 30, 0],
    ['end', '-x', '60x400', -645, 30, -845],
  ] },
  { kind: 'bend', bendPath: ['arc', -500, -145], sources: [
    ['NDX_KLBK_60-503_F_MED_214.step', '2f1f4ab3adee22f4bfabb8c1ae64c00873cbefa0f9b978e80cc9301d946e2d36'],
    ['NDX_KLBK_60-503_MED_214.step', '7905d18c0717f90867ba717a5fafa653f776af7fe43d4739718e74cba9a99044'],
  ], terminals: [
    ['start', '+z', '60x500', 250, 30, 0],
    ['end', '-x', '60x500', -645, 30, -895],
  ] },
  { kind: 'bend', bendPath: ['arc', -500, -145], sources: [
    ['NDX_KLBK_60-603_F_MED_214.step', 'fc1a66400523869e93ca9226e76ee4a51be5658e63f84f58e84b0c01aeca9a50'],
    ['NDX_KLBK_60-603_MED_214.step', '6d4178686f1396fb9bea0e12ac40ee784ee5de90042d9bb9248097f1865c86fb'],
  ], terminals: [
    ['start', '+z', '60x600', 300, 30, 0],
    ['end', '-x', '60x600', -645, 30, -945],
  ] },
  { kind: 'tee', sources: [
    ['NDX_KLT_60-203_F_MED_214.step', '5e1568cee10326c7e93f342fcdc8330629a4c9263a939b72f0cf000a1c5a721a'],
    ['NDX_KLT_60-203_MED_214.step', '8e84a119258f111a61af6164478767ee3301b1a79b1b5d8cd69cd085b435687c'],
  ], terminals: [
    ['start', '-z', '60x200', -745, 30, -745],
    ['end', '+z', '60x200', -745, 30, 745],
    ['branch', '+x', '60x200', 0, 30, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_KLT_60-303_F_MED_214.step', '7f874b3f7e7c1317d768ec83329504461eac975fc2a868a943228548b124ef5f'],
    ['NDX_KLT_60-303_MED_214.step', 'd2d9934607cc4a8aac6331e732522541fe23afce08a4c621685092188b5d936f'],
  ], terminals: [
    ['start', '-z', '60x300', -795, 30, -795],
    ['end', '+z', '60x300', -795, 30, 795],
    ['branch', '+x', '60x300', 0, 30, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_KLT_60-403_F_MED_214.step', '4b8bf2148398ee68ba683e70377c118361d561199cd1088f4d42c9d8a7cad809'],
    ['NDX_KLT_60-403_MED_214.step', 'bcdb0e51a5f5bf83e1f2050b893246015c32f41911c91c5008793101647e6a71'],
  ], terminals: [
    ['start', '-z', '60x400', -845, 30, -845],
    ['end', '+z', '60x400', -845, 30, 845],
    ['branch', '+x', '60x400', 0, 30, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_KLT_60-503_F_MED_214.step', '94f8ad0b0d9c009b2edf156cac89bbb31a4980e14500a617076ef3258e635a27'],
    ['NDX_KLT_60-503_MED_214.step', 'ea8bce25fc23c16e65fad7bf6c6c9aeadd56714728f8fd67ea4e1cc6203eb2ba'],
  ], terminals: [
    ['start', '-z', '60x500', -895, 30, -895],
    ['end', '+z', '60x500', -895, 30, 895],
    ['branch', '+x', '60x500', 0, 30, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_KLT_60-603_F_MED_214.step', 'b51df169f289cb2b32533d30d00304ececb3459d859dbb502bb835c9a2e66ea3'],
    ['NDX_KLT_60-603_MED_214.step', '1753bdc2a99b91d53758b9851df90a70c56de2b3e169f1448d4c8064ac9d7b95'],
  ], terminals: [
    ['start', '-z', '60x600', -945, 30, -945],
    ['end', '+z', '60x600', -945, 30, 945],
    ['branch', '+x', '60x600', 0, 30, 0],
  ] },
  { kind: 'bend', bendPath: ['arc', 500, -250], sources: [
    ['NDX_WSBR_105-200_E3_MED_214.step', 'e640a3780335a4039bb571993c06ef4031c787180ff066e44e8693a98f71b790'],
    ['NDX_WSBR_105-200_F_MED_214.step', '688a7104e3ba5e06371302ccfd62430794c6f165feebe2c244d4bf383908996f'],
    ['NDX_WSBR_105-200_MED_214.step', 'eff867afbe7004381890f83a53bceb945fcb1b1936324c46348205d8f94a4444'],
  ], terminals: [
    ['start', '+x', '105x200', 750, 52.5, -850],
    ['end', '+z', '105x200', -100, 52.5, 0],
  ] },
  { kind: 'bend', bendPath: ['arc', 500, -250], sources: [
    ['NDX_WSBR_105-300_E3_MED_214.step', '2637a37faa7b871e00bb69c143e8350550d99db5230927557aa5828f2898cb1d'],
    ['NDX_WSBR_105-300_F_MED_214.step', '29b2a9785cde3aa7f34cc1b4423fcb248e0c95091e652a4e3b2601624d7bee13'],
    ['NDX_WSBR_105-300_MED_214.step', 'f72d1f30b339babd99196c49fbd3465ec665c82195cebf07fe2e51d921c8d57e'],
  ], terminals: [
    ['start', '+x', '105x300', 750, 52.5, -900],
    ['end', '+z', '105x300', -150, 52.5, 0],
  ] },
  { kind: 'bend', bendPath: ['arc', 500, -250], sources: [
    ['NDX_WSBR_105-400_E3_MED_214.step', '080b22ce5ef44d03fa3034da23d3211bda1d4bb307e5bf79c980ba90a9a975b1'],
    ['NDX_WSBR_105-400_F_MED_214.step', 'a88fdab5704a54c06e1df2c9dcbe7815ec30bbc1873f4f224c417010e85acb56'],
    ['NDX_WSBR_105-400_MED_214.step', 'f3a3e883ddefaa9fe30406e3f9ac3cbb98a9af544b5d6177ecb8b91c6c652754'],
  ], terminals: [
    ['start', '+x', '105x400', 750, 52.5, -950],
    ['end', '+z', '105x400', -200, 52.5, 0],
  ] },
  { kind: 'bend', bendPath: ['arc', 500, -250], sources: [
    ['NDX_WSBR_105-500_E3_MED_214.step', '8fc11976c73a7c56a03c22895306b1c3da4e551c81e5163689850ca1165a6bcc'],
    ['NDX_WSBR_105-500_F_MED_214.step', 'dc886480421048d83b36920fe243307968ad87839fb3f32b56c1587877c438c8'],
    ['NDX_WSBR_105-500_MED_214.step', 'bf6e26aada0127f2b8055239f301da09e307716a4df0af524cdee5075f5ab14c'],
  ], terminals: [
    ['start', '+x', '105x500', 750, 52.5, -1000],
    ['end', '+z', '105x500', -250, 52.5, 0],
  ] },
  { kind: 'bend', bendPath: ['arc', 500, -250], sources: [
    ['NDX_WSBR_105-600_E3_MED_214.step', '454bcf0ff2891355e11cad4cbdfb8c4e6c16b79b45befa1d04eb46db434fa32d'],
    ['NDX_WSBR_105-600_F_MED_214.step', '38aa5d49ce7736226cb0d04f30b488830059785406be038136627b11216d8f3c'],
    ['NDX_WSBR_105-600_MED_214.step', '466e35dfc318c2bc98f068577c05ba462a1097f24edd3066083f7036adb3aed8'],
  ], terminals: [
    ['start', '+x', '105x600', 750, 52.5, -1050],
    ['end', '+z', '105x600', -300, 52.5, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_WSTAR_105-200_E3_MED_214.step', '5dd588c2da6860aa132967417cfecebff940184568af0c64d1d405cc73928345'],
    ['NDX_WSTAR_105-200_F_MED_214.step', 'ef8c56683483eaca29847ddd1e12be52948a62bb12fe6f926ccc4c353e210b46'],
    ['NDX_WSTAR_105-200_MED_214.step', '150f66c92d03942f5847b5641b0250d2f5e8b2c0d7c03cbd850447839c359823'],
  ], terminals: [
    ['branch', '+x', '110x208.5', 0, 55, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_WSTAR_105-300_E3_MED_214.step', '81e41d65731c2305d7e5806a2f4ee8ccebfb3ba2684c8d015dd2c6ac2cc2881b'],
    ['NDX_WSTAR_105-300_F_MED_214.step', '6ce86f94cd1310b96355d5f307b9648ae6f657c4ddb01a71f15078b83c151129'],
    ['NDX_WSTAR_105-300_MED_214.step', 'bfbeb33503abde3456251732a4ca45a9b3588c2c6cabfa307aadf0f9b4584cea'],
  ], terminals: [
    ['branch', '+x', '110x308.5', 0, 55, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_WSTAR_105-400_E3_MED_214.step', '5c04ba7150d1ee55a49aa295500ad0aee0b4f146bc546eba409450d60366f586'],
    ['NDX_WSTAR_105-400_F_MED_214.step', '235c8a1fe9ca298dc2bc0cbf1e0f3c404c2db82ba13012b442957122a2de93b6'],
    ['NDX_WSTAR_105-400_MED_214.step', 'a56468b9514dbec087ccc25ea18ce42e9cbe74ae8376c7d61947374248385340'],
  ], terminals: [
    ['branch', '+x', '110x408.5', 0, 55, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_WSTAR_105-500_E3_MED_214.step', '141f9910af5faae4db9bbd4f9e907c9b16d0d6bcf4e376dd544cfa88073ea485'],
    ['NDX_WSTAR_105-500_F_MED_214.step', 'cdf214405ef923d7d007277ff804d91a91354a7c6a8bd8d203e10ec45529758f'],
    ['NDX_WSTAR_105-500_MED_214.step', 'a662f81f68255872de93938e4d9952050b312d5f36fc82ec2a93015af2ffaf40'],
  ], terminals: [
    ['branch', '+x', '110x508.5', 0, 55, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_WSTAR_105-600_E3_MED_214.step', 'bceed9b3a346ec4cca110d32129a4a22c0674f834bf7cc7ca032894a99b125d9'],
    ['NDX_WSTAR_105-600_F_MED_214.step', '3e2e858c24dfa9cee4940213f5a3a079172fc21d61c7cf7f5b71558e5264cdc4'],
    ['NDX_WSTAR_105-600_MED_214.step', 'ff696c8a30617d51af693d758db899c04c54c5e758343c81d102a99e30b7992a'],
  ], terminals: [
    ['branch', '+x', '110x608.5', 0, 55, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_WSTR_105-200_E3_MED_214.step', '3b7637ecce0c0003ae06f4066a895465b3853acb5f7fe20446b1f72049ec798d'],
    ['NDX_WSTR_105-200_F_MED_214.step', '69bf2a675873cd84edad4cece3c88123a187d9ca603373161214c379a39362ca'],
    ['NDX_WSTR_105-200_MED_214.step', 'a5efffa37614d6b7bcb6b8d3fdd64c4c916f35e704ba3e0f2475634b25333d86'],
  ], terminals: [
    ['start', '-z', '105x200', -850, 52.5, -850],
    ['end', '+z', '105x200', -850, 52.5, 850],
    ['branch', '+x', '105x200', 0, 52.5, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_WSTR_105-300_E3_MED_214.step', 'c2ac4cf4a83f98f461bc5bf82b621ac42d840f937b1cb344b84c451e7febd095'],
    ['NDX_WSTR_105-300_F_MED_214.step', '280d7bb019aa9ea76eb2880a3b104ca5935ee3263ac21cf4e78ff65a3bcadbd2'],
    ['NDX_WSTR_105-300_MED_214.step', 'eed078c4745b316052d807e15edec6d54518a0ef86b8ada37f5201ab4b5c6c2a'],
  ], terminals: [
    ['start', '-z', '105x300', -900, 52.5, -900],
    ['end', '+z', '105x300', -900, 52.5, 900],
    ['branch', '+x', '105x300', 0, 52.5, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_WSTR_105-400_E3_MED_214.step', 'ea2f628e8d64bda7a30d1bed7a1c9100d7c6396e98b718e890cbffcd0699f94b'],
    ['NDX_WSTR_105-400_F_MED_214.step', 'd6e94c2804f13fc35f40aea85e8138710e50d97f9f69bb808a104d14f10ee10d'],
    ['NDX_WSTR_105-400_MED_214.step', '5c98f5030e042933ebdda0ec1e43325e6c8988dd5a65f848c9e86c8d3da27090'],
  ], terminals: [
    ['start', '-z', '105x400', -950, 52.5, -950],
    ['end', '+z', '105x400', -950, 52.5, 950],
    ['branch', '+x', '105x400', 0, 52.5, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_WSTR_105-500_E3_MED_214.step', 'fb724a5f783d965ca964d51a611032c1a8e795b580eb7723e75dc9390d701be0'],
    ['NDX_WSTR_105-500_F_MED_214.step', 'f73b7d36f48070d5435983980b9615400f2e6f9ac0d2ac805b29863ed1014498'],
    ['NDX_WSTR_105-500_MED_214.step', '50bd59b78469d09af23a683967b46a96686b19e265ff3c83ce465b1f2738f35a'],
  ], terminals: [
    ['start', '-z', '105x500', -1000, 52.5, -1000],
    ['end', '+z', '105x500', -1000, 52.5, 1000],
    ['branch', '+x', '105x500', 0, 52.5, 0],
  ] },
  { kind: 'tee', sources: [
    ['NDX_WSTR_105-600_E3_MED_214.step', '6e6f88ed1c25084507c01fe522f2348c34e9b78fb90f8e7010f3b31d520201de'],
    ['NDX_WSTR_105-600_F_MED_214.step', '7829ff8b8b719d67095a15f8f78c8ef077971e2c8e0d7cbbed3a8ff1aaa5852c'],
    ['NDX_WSTR_105-600_MED_214.step', '1375a79f6b747f200387abea0dd2d27e8234c21664a31779b9aec9ecffe2a2a1'],
  ], terminals: [
    ['start', '-z', '105x600', -1050, 52.5, -1050],
    ['end', '+z', '105x600', -1050, 52.5, 1050],
    ['branch', '+x', '105x600', 0, 52.5, 0],
  ] },
  { kind: 'bend', bendPath: ['arc', 720, 110.5], sources: [
    ['RMRK29_HYXAL.step', 'ea1207e78562946370b1361b95bb30e1836076e05d0b15e29f8fd571e14b54ba'],
  ], terminals: [
    ['start', '-z', '77x221', 0, 38.5, 0],
    ['end', '+x', '77x221', 829.5, 38.5, 830.5],
  ] },
  { kind: 'bend', bendPath: ['arc', 770, 110.5], sources: [
    ['RMRK39_HYXAL.step', 'd15cddd535f4f51699e57be8a8d9cbfebc8866deb053d8d1fb8bc1d72b072c8a'],
  ], terminals: [
    ['start', '-z', '77x321', 0, 38.5, 0],
    ['end', '+x', '77x321', 879.5, 38.5, 880.5],
  ] },
  { kind: 'bend', bendPath: ['arc', 820, 110.5], sources: [
    ['RMRK49_HYXAL.step', '985b7bede127db08d105d943f14354c6faf612072e43e65ca6175953c78f6190'],
  ], terminals: [
    ['start', '-z', '77x421', 0, 38.5, 0],
    ['end', '+x', '77x421', 929.5, 38.5, 930.5],
  ] },
  { kind: 'bend', bendPath: ['arc', 870, 110.5], sources: [
    ['RMRK59_HYXAL.step', '7b058180c26ceda219a0898db79b04e0695734c691e461534622322d88fb9c98'],
  ], terminals: [
    ['start', '-z', '77x521', 0, 38.5, 0],
    ['end', '+x', '77x521', 979.5, 38.5, 980.5],
  ] },
  { kind: 'bend', bendPath: ['arc', 920, 110.5], sources: [
    ['RMRK69_HYXAL.step', 'eaaae225817719008a1d11d42ac4cfa7feb3708bc8753096f56716117105a9ab'],
  ], terminals: [
    ['start', '-z', '77x621', 0, 38.5, 0],
    ['end', '+x', '77x621', 1029.5, 38.5, 1030.5],
  ] },
  { kind: 'tee', sources: [
    ['RMRT20_HYXAL.step', '35fac417e436414c6484fae9a12e8bdeaa33866d85f8181b2246afe1f9641519'],
  ], terminals: [
    ['start', '-z', '77x221', 0, 38.5, 0],
    ['end', '+z', '77x221', 0, 38.5, 1595],
    ['branch', '+x', '77x221', 799.5, 38.5, 797.5],
  ] },
  { kind: 'tee', sources: [
    ['RMRT30_HYXAL.step', 'a9bf9e1b60ffde9ca3a8bc44f01416d36095c93a9cd77d664ecf762402c9bbc6'],
  ], terminals: [
    ['start', '-z', '77x321', 0, 38.5, 0],
    ['end', '+z', '77x321', 0, 38.5, 1695],
    ['branch', '+x', '77x321', 849.5, 38.5, 847.5],
  ] },
  { kind: 'tee', sources: [
    ['RMRT40_HYXAL.step', '200155fedebf5a4a85f1c8b9490076f6b65bb1bc10ddbe9ccdaea2cdf976fa8e'],
  ], terminals: [
    ['start', '-z', '77x421', 0, 38.5, 0],
    ['end', '+z', '77x421', 0, 38.5, 1795],
    ['branch', '+x', '77x421', 899.5, 38.5, 897.5],
  ] },
  { kind: 'tee', sources: [
    ['RMRT50_HYXAL.step', '60e4e570b062ee5438359a4a39fb0e67eeb9963266caed39147bac2b6c014d6e'],
  ], terminals: [
    ['start', '-z', '77x521', 0, 38.5, 0],
    ['end', '+z', '77x521', 0, 38.5, 1895],
    ['branch', '+x', '77x521', 949.5, 38.5, 947.5],
  ] },
  { kind: 'tee', sources: [
    ['RMRT60_HYXAL.step', 'a51ab94cdba3738e5247c31258606a23c7e3ed401455cbddc04be3bc151d1ca4'],
  ], terminals: [
    ['start', '-z', '77x621', 0, 38.5, 0],
    ['end', '+z', '77x621', 0, 38.5, 1995],
    ['branch', '+x', '77x621', 999.5, 38.5, 997.5],
  ] },
  { kind: 'bend', bendPath: ['arc', 720, 113], sources: [
    ['RMSK29_HYXAL.step', '3c1f687d29d39a6d666c6eedca217e9cf02856769a8b7f3989530f64b72487f1'],
  ], terminals: [
    ['start', '-z', '114x226', 0, 57, 0],
    ['end', '+x', '114x226', 837, 57, 833],
  ] },
  { kind: 'bend', bendPath: ['arc', 770, 113], sources: [
    ['RMSK39_HYXAL.step', '826f31a1b9c6f1df36f5cb1c22d71dd7501ae9a4f57b84d80d7abd4f002a3fa7'],
  ], terminals: [
    ['start', '-z', '114x326', 0, 57, 0],
    ['end', '+x', '114x326', 887, 57, 883],
  ] },
  { kind: 'bend', bendPath: ['arc', 820, 113], sources: [
    ['RMSK49_HYXAL.step', 'a72de709dde4bfa914b1406f62528d5aee5a37e4b0d143caa6b0b41692b5872f'],
  ], terminals: [
    ['start', '-z', '114x426', 0, 57, 0],
    ['end', '+x', '114x426', 937, 57, 933],
  ] },
  { kind: 'bend', bendPath: ['arc', 870, 113], sources: [
    ['RMSK59_HYXAL.step', '7ccb5ffe442c6e5fae4eb656214604184ae613fc427bf94ef25f403019c7d8e7'],
  ], terminals: [
    ['start', '-z', '114x526', 0, 57, 0],
    ['end', '+x', '114x526', 987, 57, 983],
  ] },
  { kind: 'bend', bendPath: ['arc', 920, 113], sources: [
    ['RMSK69_HYXAL.step', '4725c79aa6f2501bf7c3b81d8f43022215eab77353c45fa80c16b02b6459cb2e'],
  ], terminals: [
    ['start', '-z', '114x626', 0, 57, 0],
    ['end', '+x', '114x626', 1037, 57, 1033],
  ] },
  { kind: 'climb', sources: [
    ['RMSKVI29_HYXAL.step', '768720ee895f31c309ad51fb24887a93bb6e423fef6ba2dfa383725cd151061a'],
  ], terminals: [
    ['start', '-z', '114x226', 0, 57, 0],
    ['end', '+y', '114x226', 0, 751, 693],
  ] },
  { kind: 'climb', sources: [
    ['RMSKVI39_HYXAL.step', 'a13add75b124d4fc17d47f14d5e0a85a5fadb9313cac91488ff489beb02f11d4'],
  ], terminals: [
    ['start', '-z', '114x326', 0, 57, 0],
    ['end', '+y', '114x326', 0, 751, 693],
  ] },
  { kind: 'climb', sources: [
    ['RMSKVI49_HYXAL.step', 'f6fe5ed65c1a882a2ae1cbf62f1aa55a7165be64ff9a60d95dbc91f361f1e3c0'],
  ], terminals: [
    ['start', '-z', '114x426', 0, 57, 0],
    ['end', '+y', '114x426', 0, 751, 693],
  ] },
  { kind: 'climb', sources: [
    ['RMSKVI59_HYXAL.step', 'c408f62e8bae61ba926e82fc56bed91d9627963fb6ee5295c0b7235dbf154dc3'],
  ], terminals: [
    ['start', '-z', '114x526', 0, 57, 0],
    ['end', '+y', '114x526', 0, 751, 693],
  ] },
  { kind: 'climb', sources: [
    ['RMSKVI69_HYXAL.step', '654c7083b5dc9da68097a7c01eb2842f3c4155ffa9bb09a7f22978f783faade2'],
  ], terminals: [
    ['start', '-z', '114x626', 0, 57, 0],
    ['end', '+y', '114x626', 0, 751, 693],
  ] },
  { kind: 'drop', sources: [
    ['RMSKVO29_HYXAL.step', 'b9008d77bcd5ff16c8e9b836bfbbb21d1364c1199ba82c75d0b133dc83ff5cfb'],
  ], terminals: [
    ['start', '-z', '114x226', 0, 694, 0],
    ['end', '-y', '114x226', 0, 0, 693],
  ] },
  { kind: 'drop', sources: [
    ['RMSKVO39_HYXAL.step', '979a8bd293efc53b06332d4d36ca19eae54c1b797f11b3df43e926be1c09ba05'],
  ], terminals: [
    ['start', '-z', '114x326', 0, 694, 0],
    ['end', '-y', '114x326', 0, 0, 693],
  ] },
  { kind: 'drop', sources: [
    ['RMSKVO49_HYXAL.step', '0a360473bebed3f760f46193d70fa090a79e319bad0d583bb2558b57adf20071'],
  ], terminals: [
    ['start', '-z', '114x426', 0, 694, 0],
    ['end', '-y', '114x426', 0, 0, 693],
  ] },
  { kind: 'drop', sources: [
    ['RMSKVO59_HYXAL.step', '4b96db93225a51b5deceba55574b8fd4d049cd16351a778323409a110af914e5'],
  ], terminals: [
    ['start', '-z', '114x526', 0, 694, 0],
    ['end', '-y', '114x526', 0, 0, 693],
  ] },
  { kind: 'drop', sources: [
    ['RMSKVO69_HYXAL.step', 'eb9baa1809ffcb9dce5d1aa7a643d1944ae40b2b8bac1d46b8d00136413a1b54'],
  ], terminals: [
    ['start', '-z', '114x626', 0, 694, 0],
    ['end', '-y', '114x626', 0, 0, 693],
  ] },
  { kind: 'tee', sources: [
    ['RMST20_HYXAL.step', 'ecdfde95ea077f133b41694d09a4596aa8a75dffab26d7ead5ca3396e813f8f4'],
  ], terminals: [
    ['start', '-z', '114x226', 0, 57, 0],
    ['end', '+z', '114x226', 0, 57, 1595],
    ['branch', '+x', '114x226', 802, 57, 797.5],
  ] },
  { kind: 'tee', sources: [
    ['RMST30_HYXAL.step', '9e5d15ae77439bb3fbe1b04cce9fac923e9425fad79a626275dbee24d0df9eff'],
  ], terminals: [
    ['start', '-z', '114x326', 0, 57, 0],
    ['end', '+z', '114x326', 0, 57, 1695],
    ['branch', '+x', '114x326', 852, 57, 847.5],
  ] },
  { kind: 'tee', sources: [
    ['RMST40_HYXAL.step', '75cba9c2d64b0a634e3a74b195fa3dc048b0ce4c23014ab737f937ca861ce268'],
  ], terminals: [
    ['start', '-z', '114x426', 0, 57, 0],
    ['end', '+z', '114x426', 0, 57, 1795],
    ['branch', '+x', '114x426', 902, 57, 897.5],
  ] },
  { kind: 'tee', sources: [
    ['RMST50_HYXAL.step', '41944cca0d81d704a6a0d58845496c76bf015eebafa5f24cd3c7606a837d4229'],
  ], terminals: [
    ['start', '-z', '114x526', 0, 57, 0],
    ['end', '+z', '114x526', 0, 57, 1895],
    ['branch', '+x', '114x526', 952, 57, 947.5],
  ] },
  { kind: 'tee', sources: [
    ['RMST60_HYXAL.step', '0c106e26318146dd2b38085e8ebcd0eeaf6584e64e354e438f488551ea68dd38'],
  ], terminals: [
    ['start', '-z', '114x626', 0, 57, 0],
    ['end', '+z', '114x626', 0, 57, 1995],
    ['branch', '+x', '114x626', 1002, 57, 997.5],
  ] },
  { kind: 'bend', bendPath: ['miter', 335, 318], sources: [
    ['RMTK29_HYXAL.step', 'c160b17b2299198603282b09ec5d71b97a0c5955f01f674f5828b19d1d41bbba'],
  ], terminals: [
    ['start', '-z', '150x244', 0, 75, 0],
    ['end', '+x', '150x244', 653, 75, 653],
  ] },
  { kind: 'bend', bendPath: ['miter', 363, 340], sources: [
    ['RMTK39_HYXAL.step', 'c87343a6ed88d529cb5edae44e5a9e10bbc3c2c751fc2fd3b469ae181b143baa'],
  ], terminals: [
    ['start', '-z', '150x344', 0, 75, 0],
    ['end', '+x', '150x344', 703, 75, 703],
  ] },
  { kind: 'bend', bendPath: ['miter', 391, 362], sources: [
    ['RMTK49_HYXAL.step', '91b68ab8d1063127f7073f7213b86be4aa65f473fe67b81b20492b0eb2efd1e1'],
  ], terminals: [
    ['start', '-z', '150x444', 0, 75, 0],
    ['end', '+x', '150x444', 753, 75, 753],
  ] },
  { kind: 'bend', bendPath: ['miter', 419, 384], sources: [
    ['RMTK59_HYXAL.step', 'ec7944bfdbeaf9347ac6735dfc0a602b45c36c34de634a2f8f9265c4dc8bcc72'],
  ], terminals: [
    ['start', '-z', '150x544', 0, 75, 0],
    ['end', '+x', '150x544', 803, 75, 803],
  ] },
  { kind: 'bend', bendPath: ['miter', 447, 406], sources: [
    ['RMTK69_HYXAL.step', 'ea7af8e0fda99038ef4ae481c484797087777051a2964315b46d9bc261ef9014'],
  ], terminals: [
    ['start', '-z', '150x644', 0, 75, 0],
    ['end', '+x', '150x644', 853, 75, 853],
  ] },
  { kind: 'climb', sources: [
    ['RMTKVI29_HYXAL.step', '3b78b5472cf1a0ae9747f34fc6d857171727bd7c51c9b19f15f4668f30397a99'],
  ], terminals: [
    ['start', '-z', '150x244', 0, 75, 0],
    ['end', '+y', '150x244', 0, 750, 675],
  ] },
  { kind: 'climb', sources: [
    ['RMTKVI39_HYXAL.step', 'e77d05fa3e6ff543e5867ee1851d651ec002a53fdb25853d16c827cbf26d80f2'],
  ], terminals: [
    ['start', '-z', '150x344', 0, 75, 0],
    ['end', '+y', '150x344', 0, 750, 675],
  ] },
  { kind: 'climb', sources: [
    ['RMTKVI49_HYXAL.step', 'eba6184f9a5ed7858b796fd5b8629349b6b27353fe2de553d39823ab4b85ec6a'],
  ], terminals: [
    ['start', '-z', '150x444', 0, 75, 0],
    ['end', '+y', '150x444', 0, 750, 675],
  ] },
  { kind: 'climb', sources: [
    ['RMTKVI59_HYXAL.step', '2a38aa54feb59abff5fb28070e037bc5aa8938987fb5e85a85aa1afdc5ea252e'],
  ], terminals: [
    ['start', '-z', '150x544', 0, 75, 0],
    ['end', '+y', '150x544', 0, 750, 675],
  ] },
  { kind: 'climb', sources: [
    ['RMTKVI69_HYXAL.step', '0770f785cff0600ae3d8804c3d4e135c03f6fcfe3c57b28af985a2b1f03c6149'],
  ], terminals: [
    ['start', '-z', '150x644', 0, 75, 0],
    ['end', '+y', '150x644', 0, 750, 675],
  ] },
  { kind: 'drop', sources: [
    ['RMTKVO29_HYXAL.step', '316f55a653cef2d4fde9e7b247cea910d67e7956b21df81d648361d61fd16be1'],
  ], terminals: [
    ['start', '-z', '150x244', 0, 675, 0],
    ['end', '-y', '150x244', 0, 0, 675],
  ] },
  { kind: 'drop', sources: [
    ['RMTKVO39_HYXAL.step', '7b512e2364f82cfa7d41ea45958ecd1a41db570aadbe427f2427ebbb2f69430c'],
  ], terminals: [
    ['start', '-z', '150x344', 0, 675, 0],
    ['end', '-y', '150x344', 0, 0, 675],
  ] },
  { kind: 'drop', sources: [
    ['RMTKVO49_HYXAL.step', '164f03c13d6368571f5b7ca45bdc13c089e5cc73b610c1dd176117735054ea74'],
  ], terminals: [
    ['start', '-z', '150x444', 0, 675, 0],
    ['end', '-y', '150x444', 0, 0, 675],
  ] },
  { kind: 'drop', sources: [
    ['RMTKVO59_HYXAL.step', '59f75ddbd99a3d6b2614b1c8a4483f851f488222057c675fbcb7cb4f88e042e8'],
  ], terminals: [
    ['start', '-z', '150x544', 0, 675, 0],
    ['end', '-y', '150x544', 0, 0, 675],
  ] },
  { kind: 'drop', sources: [
    ['RMTKVO69_HYXAL.step', 'b1a21100841c10a16c663e74f5a5d0efb7d2661d54ddd0eaa77f7526ffb189c8'],
  ], terminals: [
    ['start', '-z', '150x644', 0, 675, 0],
    ['end', '-y', '150x644', 0, 0, 675],
  ] },
  { kind: 'tee', sources: [
    ['RMTT20_HYXAL.step', 'a10a0a50d56cc7d9cc24ccc69dac5dfbc12bc71d5df62b6aa0e24f1ee585df0e'],
  ], terminals: [
    ['start', '-z', '150x244', 0, 75, 0],
    ['end', '+z', '150x244', 0, 75, 1300],
    ['branch', '+x', '150x244', 653, 75, 650],
  ] },
  { kind: 'tee', sources: [
    ['RMTT30_HYXAL.step', 'bfefa61cbb91530064603410078ca5aeb1a42a8b993ad1b39f3e2277790243e9'],
  ], terminals: [
    ['start', '-z', '150x344', 0, 75, 0],
    ['end', '+z', '150x344', 0, 75, 1400],
    ['branch', '+x', '150x344', 703, 75, 700],
  ] },
  { kind: 'tee', sources: [
    ['RMTT40_HYXAL.step', '6c3f2bd222aa11e6a043c9fe6ec7aac64a0f06f647f7643a32b62184e81c694e'],
  ], terminals: [
    ['start', '-z', '150x444', 0, 75, 0],
    ['end', '+z', '150x444', 0, 75, 1500],
    ['branch', '+x', '150x444', 753, 75, 750],
  ] },
  { kind: 'tee', sources: [
    ['RMTT50_HYXAL.step', 'dcbd6fde98fa1824b68d856a510688b948190816c8385090f02fb5d5f087feeb'],
  ], terminals: [
    ['start', '-z', '150x544', 0, 75, 0],
    ['end', '+z', '150x544', 0, 75, 1600],
    ['branch', '+x', '150x544', 803, 75, 800],
  ] },
  { kind: 'tee', sources: [
    ['RMTT60_HYXAL.step', '5cfbde362bd359b14cae62c9c3048db72697e8a9cf609cd59a431cb889f45f3a'],
  ], terminals: [
    ['start', '-z', '150x644', 0, 75, 0],
    ['end', '+z', '150x644', 0, 75, 1700],
    ['branch', '+x', '150x644', 853, 75, 850],
  ] },
];
