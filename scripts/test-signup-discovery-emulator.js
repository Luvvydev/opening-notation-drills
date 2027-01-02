const assert = require("node:assert/strict");
const { initializeApp, deleteApp } = require("firebase/app");
const { getAuth, connectAuthEmulator, createUserWithEmailAndPassword } = require("firebase/auth");
const {
  getFirestore, connectFirestoreEmulator, doc, collection, getDocs, getDoc,
  setDoc, serverTimestamp, runTransaction, deleteDoc, terminate
} = require("firebase/firestore");

const project = process.env.GCLOUD_PROJECT || "demo-chessdrills";
if (!project.startsWith("demo-")) throw new Error("Signup discovery tests require a demo project");
const apps = [];

async function account(name) {
  const app = initializeApp({ projectId: project, apiKey: "fake-api-key" }, name);
  apps.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  const credential = await createUserWithEmailAndPassword(auth, name + Date.now() + "@example.test", "LocalTest123!");
  return { db, uid: credential.user.uid };
}

async function denied(action) {
  await assert.rejects(action, error => error.code === "permission-denied");
}

const answer = (reportedSource = "youtube", other = "") => ({ reportedSource, other, createdAt: serverTimestamp() });

async function test() {
  const owner = await account("owner");
  const second = await account("second");
  const own = doc(owner.db, "signupDiscovery", owner.uid);
  const other = doc(second.db, "signupDiscovery", second.uid);

  await runTransaction(owner.db, async transaction => {
    const existing = await transaction.get(own);
    assert.equal(existing.exists(), false);
    transaction.set(own, answer());
  });
  assert.equal((await getDoc(own)).data().reportedSource, "youtube");

  await denied(() => setDoc(own, answer("reddit")));
  await denied(() => deleteDoc(own));
  await denied(() => getDoc(doc(second.db, "signupDiscovery", owner.uid)));
  await denied(() => getDocs(collection(owner.db, "signupDiscovery")));
  await denied(() => setDoc(doc(owner.db, "signupDiscovery", second.uid), answer()));
  await denied(() => setDoc(other, answer("unrecognized")));
  await denied(() => setDoc(other, answer("other", "x".repeat(121))));
  await denied(() => setDoc(other, answer("youtube", "unrelated")));
  await setDoc(other, answer("other", "newsletter"));
  assert.equal((await getDoc(other)).data().other, "newsletter");

  console.log("Signup discovery rules passed: private owner create/get, immutable response, source/length validation.");
}

test().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  for (const app of apps) {
    await terminate(getFirestore(app));
    await deleteApp(app);
  }
});
