import { defineRailway, github, postgres, project, service, volume } from "railway/iac";

export default defineRailway(() => {
  const Postgres = postgres("Postgres", { region: "sfo", volume: { allowOnlineResize: true, region: "sfo", sizeMB: 500 } });
  Postgres.deploy = { multiRegionConfig: { sfo: { numReplicas: 1 } } };
  Postgres.networking = { privateNetworkEndpoint: "postgres" };
  const legionRollerBackendVolume = volume("legion-roller-backend-volume", { alerts: { usage: { "100": {}, "80": {}, "95": {} } }, allowOnlineResize: true, region: "sfo", sizeMB: 5000 });
  const postgresVolume = volume("postgres-volume", { alerts: { usage: { "100": {}, "80": {}, "95": {} } }, allowOnlineResize: true, region: "sfo", sizeMB: 500 });
  const legionRollerBackend = service("legion-roller-backend", {
    source: github("sergiobarriaigor-crypto/legion-roller-backend", { branch: "main", checkSuites: false }),
    build: { buildEnvironment: "V3", builder: "RAILPACK" },
    // Aplica las migraciones pendientes y luego arranca (antes lo decía railway.json).
    start: "npm run start:prod",
    replicas: { "sfo": 1 },
    volumeMounts: { "/app/uploads": legionRollerBackendVolume },
  });

  return project("worthy-upliftment", {
    variables: { managed: false },
    resources: [legionRollerBackend, Postgres, legionRollerBackendVolume, postgresVolume],
  });
});
