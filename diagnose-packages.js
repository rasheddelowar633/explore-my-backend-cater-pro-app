import { connectDB, closeDB, collections } from "./src/config/db.js";

try {
  await connectDB();

  console.log("\n--- MANAGERS ---");
  const managers = await collections.user
    .find(
      { email: { $in: ["manager@caterpro.com", "manager2@caterpro.com"] } },
      { projection: { email: 1, role: 1, status: 1 } }
    )
    .toArray();

  console.table(managers.map(m => ({
    email: m.email,
    role: m.role,
    status: m.status,
    id: String(m._id)
  })));

  console.log("\n--- PACKAGE SUMMARY ---");
  const packages = await collections.packages.find({}).toArray();

  console.table(packages.map(p => ({
    name: p.name,
    status: p.status,
    managerId: String(p.managerId),
    featured: p.featured
  })));

  console.log("\n--- PUBLIC API FILTER RESULT ---");
  const activeManagers = await collections.user
    .find({ role: "manager", status: "active" }, { projection: { _id: 1 } })
    .toArray();

  const visibleCount = await collections.packages.countDocuments({
    status: "active",
    managerId: { $in: activeManagers.map(m => m._id) }
  });

  console.log("Active managers:", activeManagers.length);
  console.log("Public packages:", visibleCount);

} catch (error) {
  console.error(error);
} finally {
  await closeDB();
}
