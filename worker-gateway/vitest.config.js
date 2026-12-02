import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';
import { readFileSync } from 'node:fs';

export default defineWorkersConfig({
	test: {
		poolOptions: {
			workers: {
				miniflare: {
					compatibilityDate: '2025-09-23',
					r2Buckets: ['MY_BUCKET'],
					kvNamespaces: ['TOKENS'],
					d1Databases: ['DB'],
					bindings: {
						JWT_SECRET: 'local-test-secret-at-least-thirty-two-characters',
						FRONTEND_URL: 'http://localhost:5173',
						ALLOWED_ORIGINS: 'http://localhost:5173',
						TEST_SCHEMA: readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'),
					},
				},
			},
		},
	},
});
