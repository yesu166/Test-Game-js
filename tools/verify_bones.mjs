import fs from 'fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

function parseClean(path) {
  const b = fs.readFileSync(path);
  const jl = b.readUInt32LE(12);
  const j = JSON.parse(b.toString('utf8', 20, 20 + jl));
  delete j.textures;
  delete j.images;
  delete j.samplers;
  for (const m of j.materials || []) {
    delete m.normalTexture;
    delete m.emissiveTexture;
    delete m.occlusionTexture;
    if (m.pbrMetallicRoughness) {
      delete m.pbrMetallicRoughness.baseColorTexture;
      delete m.pbrMetallicRoughness.metallicRoughnessTexture;
    }
  }
  let js = Buffer.from(JSON.stringify(j), 'utf8');
  const pad = (4 - (js.length % 4)) % 4;
  js = Buffer.concat([js, Buffer.alloc(pad, 0x20)]);
  const rest = b.subarray(20 + jl);
  const h = Buffer.alloc(12);
  h.write('glTF', 0);
  h.writeUInt32LE(2, 4);
  h.writeUInt32LE(12 + 8 + js.length + rest.length, 8);
  const ch = Buffer.alloc(8);
  ch.writeUInt32LE(js.length, 0);
  ch.writeUInt32LE(0x4e4f534a, 4);
  const full = Buffer.concat([h, ch, js, rest]);
  const ab = full.buffer.slice(full.byteOffset, full.byteOffset + full.byteLength);
  return new Promise((res, rej) => new GLTFLoader().parse(ab, '', res, rej));
}

const girlReq = [
  'Hips_43','Spine_36','Chest_35','Neck_6','Head_5',
  'Left_shoulder_15','Left_arm_14','Left_elbow_13','Left_wrist_12',
  'Right_shoulder_24','Right_arm_23','Right_elbow_22','Right_wrist_21',
  'Left_leg_39','Left_knee_38','Left_ankle_37','Right_leg_42','Right_knee_41','Right_ankle_40',
  'Scarf1_25',
  'Cape11R_26','Cape21R_29','Cape31R_27','Cape41R_28','Cape11L_31','Cape21L_32','Cape31L_33','Cape41L_34','Cape51_30',
  'Hair12_0','Hair22_1','Hair32_2','Hair42_3','Hair52_4',
];
const boyReq = [
  'Root_02','Chest_01_JNT_03','Chest_02_JNT_04','Neck_JNT_05','Head_JNT_06',
  'L_Clavicle_JNT_00','L_Arm_JNT_050','L_Elbow_JNT_052','L_Hand_JNT_051',
  'R_Clavicle_JNT_042','R_Arm_JNT_043','R_Elbow_JNT_044','R_Hand_JNT_045',
  'L_Leg_062','L_Knee_JNT_063','L_Ankle_JNT_064','R_Leg_057','R_Knee_JNT_058','R_Ankle_JNT_059','L_Ball_JNT_065','R_Ball_JNT_060',
  'Root_Cape_067',
  'L_Frontlock_01_JNT_08','L_Frontlock_02_JNT_09','L_Frontlock_03_JNT_010',
  'R_Frontlock_01_JNT_012','R_Frontlock_02_JNT_013','R_Frontlock_03_JNT_014',
  'L_Hairlock1_01_JNT_016','L_Hairlock1_02_JNT_018','L_Hairlock2_01_JNT_019','L_Hairlock2_02_JNT_020',
  'Middle_Hairlock_01_JNT_022','Middle_Hairlock_02_JNT_023','R_Hairlock2_01_JNT_025','R_Hairlock2_02_JNT_026',
  'R_Hairlock1_01_JNT_028','R_Hairlock1_02_JNT_029','Front_Bang_01_JNT_031','Front_Bang_02_JNT_032',
  'Front_Bang_Small_01_JNT_034','Front_Bang_Small_02_JNT_036',
  'Middle_Cape_01_JNT_068','Middle_Cape_02_JNT_069','Middle_Cape_03_JNT_01','Middle_Cape_04_JNT_070',
  'R_Cape_Front_01_JNT_072','R_Cape_Front_02_JNT_074','R_Cape_Front_03_JNT_073','R_Cape_Front_04_JNT_075',
  'R_Cape_Side_01_JNT_077','R_Cape_Side_02_JNT_078','R_Cape_Side_03_JNT_079','R_Cape_Side_04_JNT_080',
  'L_Cape_Front_01_JNT_082','L_Cape_Front_02_JNT_083','L_Cape_Front_03_JNT_084','L_Cape_Front_04_JNT_085',
  'L_Cape_Side_01_JNT_087','L_Cape_Side_02_JNT_088','L_Cape_Side_03_JNT_089','L_Cape_Side_04_JNT_090',
];

for (const [tag, req] of [['girl', girlReq], ['boy', boyReq]]) {
  const gltf = await parseClean(`D:/Harness/little-lights/public/models/characters/${tag}.glb`);
  const names = new Set();
  gltf.scene.traverse((o) => {
    if (o.isBone) names.add(o.name);
  });
  const missing = req.filter((n) => !names.has(n));
  console.log(`${tag}: totalBones=${names.size} required=${req.length} missing=${JSON.stringify(missing)}`);

  const expectedCapeMaterials = tag === 'girl' ? ['cape1', 'cape2'] : ['M_Cape'];
  const foundMaterials = new Set();
  gltf.scene.traverse((object) => {
    const mesh = object;
    if (!mesh.isMesh || !mesh.material) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) foundMaterials.add(material.name);
  });
  const missingCapeMaterials = expectedCapeMaterials.filter((name) => !foundMaterials.has(name));
  console.log(`${tag}: cape glow materials expected=${JSON.stringify(expectedCapeMaterials)} missing=${JSON.stringify(missingCapeMaterials)}`);
  if (missingCapeMaterials.length > 0) throw new Error(`${tag} cape glow material profile is invalid.`);
  if (tag === 'boy') {
    gltf.scene.updateMatrixWorld(true);
    const rc = gltf.scene.getObjectByName('Root_Cape_067');
    const ps = rc.parent.getWorldScale(new THREE.Vector3());
    const chest = gltf.scene.getObjectByName('Chest_02_JNT_04');
    const cs = chest.getWorldScale(new THREE.Vector3());
    console.log('boy capeRoot parent =', rc.parent.name, 'type =', rc.parent.type, 'worldScale =', ps.toArray().map((v) => +v.toFixed(4)), 'chestWorldScale =', cs.toArray().map((v) => +v.toFixed(4)));
  }
}
