import { vi } from 'vitest'
import { loadPlatformClient } from './platform.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => loadPlatformClient('@deepseek-ai/dsh-client-ui-primitives/client'))
vi.mock('@deepseek-ai/dsh-client-ui-renderer/client', () => loadPlatformClient('@deepseek-ai/dsh-client-ui-renderer/client'))
vi.mock('@deepseek-ai/dsh-client-locale/client', () => loadPlatformClient('@deepseek-ai/dsh-client-locale/client'))
