/**
 * Service type identifiers
 */
export enum ServiceType {
    ORIGIN = 'origin',
    API_GATEWAY = 'api_gateway',
    REST_SERVICE = 'rest_service',
    DATABASE = 'database',
    CACHE = 'cache',
    MESSAGE_QUEUE = 'message_queue',
    LOAD_BALANCER = 'load_balancer',
    READ_REPLICA = 'read_replica',
}

/**
 * Port direction for connections
 */
export enum PortDirection {
    INPUT = 'input',
    OUTPUT = 'output',
    BIDIRECTIONAL = 'bidirectional',
}

/**
 * Port configuration for a service
 */
export interface PortConfig {
    /** Relative position within the service footprint (0-based) */
    cellOffsetX: number;
    cellOffsetY: number;
    /** Which edge of the cell the port is on */
    edge: 'north' | 'south' | 'east' | 'west';
    /** Port direction */
    direction: PortDirection;
}

/**
 * Configuration for a service type
 */
export interface ServiceTypeConfig {
    type: ServiceType;
    name: string;
    description: string;
    /** Grid footprint size (in cells) */
    gridWidth: number;
    gridHeight: number;
    /** CSS color for the service */
    color: string;
    /** Lucide icon name */
    icon: string;
    /** Connection ports */
    ports: PortConfig[];
    /** Simulation properties */
    baseProcessingTime: number; // ms per request
    maxConcurrency: number; // max simultaneous requests
    queueSize: number; // max queued requests
    /** Running cost per second while placed on the board */
    costPerSecond: number;
    /** Message Queue only: max accepted messages waiting for delivery */
    backlogSize?: number;
    /** Message Queue only: deliveries in flight downstream at once (consumer workers) */
    consumerConcurrency?: number;
    /** Processing time varies per request around `baseProcessingTime` (seeded) */
    variableProcessing?: boolean;
}

/** Cache sizes the player can pick: more entries cost more */
export type CacheSize = 'small' | 'medium' | 'large';

export const CACHE_SIZES: Record<CacheSize, { label: string; capacity: number; costPerSecond: number }> = {
    small: { label: 'Small', capacity: 50, costPerSecond: 1 },
    medium: { label: 'Medium', capacity: 200, costPerSecond: 2 },
    large: { label: 'Large', capacity: 1000, costPerSecond: 4 },
};

export const CACHE_SIZE_ORDER: readonly CacheSize[] = ['small', 'medium', 'large'];

export const DEFAULT_CACHE_SIZE: CacheSize = 'small';

/** Gateway rate limit slider range (requests per second). 0 means no limit. */
export const RATE_LIMIT_MIN = 5;
export const RATE_LIMIT_MAX = 200;

/** Per-service settings the player can change in the inspector */
export interface ServiceSettings {
    /** Cache only */
    cacheSize?: CacheSize;
    /** API Gateway only: requests per second it lets through. 0 or omitted: unlimited. */
    rateLimit?: number;
    /** REST Service only: add and remove instances with load (see `AUTOSCALE`) */
    autoscale?: boolean;
}

/**
 * Autoscaling policy for REST Services, target tracking like a cloud autoscaler. Every second it
 * compares the last second's demand (busy workers plus queued requests) with the capacity, and asks
 * for enough instances to bring that to `targetUtilization`. New instances bill right away but only
 * take requests after `warmupMs`. It removes one instance at a time, after `scaleInAfterMs` of
 * lower demand. Every instance has the service's workers, queue and running cost.
 */
export const AUTOSCALE = {
    maxInstances: 4,
    targetUtilization: 0.7,
    intervalMs: 1000,
    warmupMs: 3000,
    scaleInAfterMs: 5000,
} as const;

export function isCacheSize(value: unknown): value is CacheSize {
    return typeof value === 'string' && (CACHE_SIZE_ORDER as readonly string[]).includes(value);
}

export function cacheSizeOf(settings: ServiceSettings | undefined): CacheSize {
    return settings?.cacheSize ?? DEFAULT_CACHE_SIZE;
}

/** Running cost per second of a placed service, including its settings */
export function serviceCostPerSecond(type: ServiceType, settings?: ServiceSettings): number {
    if (type === ServiceType.CACHE) return CACHE_SIZES[cacheSizeOf(settings)].costPerSecond;
    return SERVICE_CONFIGS[type].costPerSecond;
}

/** Whether a service type takes this setting at all */
export function autoscales(type: ServiceType, settings: ServiceSettings | undefined): boolean {
    return type === ServiceType.REST_SERVICE && settings?.autoscale === true;
}

/** Cost of every request a Database processes (on top of its running cost) */
export const DB_OPERATION_COST = 0.1;

/** Cached entries expire after this long (simulated ms) */
export const CACHE_TTL_MS = 60000;

/**
 * All service type configurations
 */
export const SERVICE_CONFIGS: Record<ServiceType, ServiceTypeConfig> = {
    [ServiceType.ORIGIN]: {
        type: ServiceType.ORIGIN,
        name: 'Origin',
        description: 'Traffic source. Generates requests that flow through the system.',
        gridWidth: 2,
        gridHeight: 2,
        color: '#FF8B8B', // Coral
        icon: 'cloud',
        ports: [{ cellOffsetX: 1, cellOffsetY: 1, edge: 'east', direction: PortDirection.OUTPUT }],
        baseProcessingTime: 0,
        maxConcurrency: 0,
        queueSize: 0,
        costPerSecond: 0,
    },

    [ServiceType.API_GATEWAY]: {
        type: ServiceType.API_GATEWAY,
        name: 'API Gateway',
        description:
            'Single entry point in front of your services. Blocks unauthenticated bot traffic and can rate-limit requests.',
        gridWidth: 3,
        gridHeight: 2,
        color: '#88D8D8', // Soft Teal
        icon: 'globe',
        ports: [
            { cellOffsetX: 0, cellOffsetY: 0, edge: 'west', direction: PortDirection.INPUT },
            { cellOffsetX: 2, cellOffsetY: 1, edge: 'east', direction: PortDirection.OUTPUT },
        ],
        baseProcessingTime: 5,
        maxConcurrency: 20,
        queueSize: 100,
        costPerSecond: 3,
    },

    [ServiceType.REST_SERVICE]: {
        type: ServiceType.REST_SERVICE,
        name: 'REST Service',
        description: 'Business logic. Handles about 40 req/s before requests start queueing.',
        gridWidth: 2,
        gridHeight: 2,
        color: '#87CEEB', // Sky Blue
        icon: 'server',
        ports: [
            { cellOffsetX: 0, cellOffsetY: 0, edge: 'west', direction: PortDirection.INPUT },
            { cellOffsetX: 1, cellOffsetY: 1, edge: 'east', direction: PortDirection.OUTPUT },
        ],
        baseProcessingTime: 50,
        maxConcurrency: 2,
        queueSize: 20,
        costPerSecond: 2,
        variableProcessing: true,
    },

    [ServiceType.DATABASE]: {
        type: ServiceType.DATABASE,
        name: 'Database',
        description: 'Persistent storage. Slow: about 20 req/s, and every operation costs money.',
        gridWidth: 3,
        gridHeight: 3,
        color: '#D4A5FF', // Lavender
        icon: 'database',
        ports: [{ cellOffsetX: 1, cellOffsetY: 0, edge: 'north', direction: PortDirection.BIDIRECTIONAL }],
        baseProcessingTime: 100,
        maxConcurrency: 2,
        queueSize: 20,
        costPerSecond: 4,
        variableProcessing: true,
    },

    [ServiceType.CACHE]: {
        type: ServiceType.CACHE,
        name: 'Cache',
        description:
            'Fast in-memory reads. A miss fetches from downstream. Holds a limited number of keys (pick a size); writes and a one-minute expiry evict entries.',
        gridWidth: 2,
        gridHeight: 1,
        color: '#A8E6CF', // Mint
        icon: 'zap',
        ports: [
            { cellOffsetX: 0, cellOffsetY: 0, edge: 'west', direction: PortDirection.INPUT },
            { cellOffsetX: 1, cellOffsetY: 0, edge: 'east', direction: PortDirection.OUTPUT },
        ],
        baseProcessingTime: 5,
        maxConcurrency: 20,
        queueSize: 50,
        costPerSecond: 1,
    },

    [ServiceType.MESSAGE_QUEUE]: {
        type: ServiceType.MESSAGE_QUEUE,
        name: 'Message Queue',
        description:
            'Acknowledges writes instantly and delivers them downstream at a steady pace. Reads and writes that need a confirmed result (like payments) fail here.',
        gridWidth: 2,
        gridHeight: 3,
        color: '#FFCBA4', // Peach
        icon: 'mail',
        ports: [
            { cellOffsetX: 0, cellOffsetY: 0, edge: 'north', direction: PortDirection.INPUT },
            { cellOffsetX: 1, cellOffsetY: 2, edge: 'south', direction: PortDirection.OUTPUT },
        ],
        baseProcessingTime: 5,
        maxConcurrency: 10,
        queueSize: 50,
        costPerSecond: 1,
        backlogSize: 300,
        consumerConcurrency: 6,
    },

    [ServiceType.LOAD_BALANCER]: {
        type: ServiceType.LOAD_BALANCER,
        name: 'Load Balancer',
        description:
            'Sends each request to the least busy target. When a target fails, it retries the request on another one and stops using the failed target for a while.',
        gridWidth: 2,
        gridHeight: 2,
        color: '#FFE5A0', // Soft Gold
        icon: 'split',
        ports: [
            { cellOffsetX: 0, cellOffsetY: 0, edge: 'west', direction: PortDirection.INPUT },
            { cellOffsetX: 1, cellOffsetY: 0, edge: 'east', direction: PortDirection.OUTPUT },
            { cellOffsetX: 1, cellOffsetY: 1, edge: 'east', direction: PortDirection.OUTPUT },
        ],
        baseProcessingTime: 2,
        maxConcurrency: 50,
        queueSize: 50,
        costPerSecond: 1,
    },

    [ServiceType.READ_REPLICA]: {
        type: ServiceType.READ_REPLICA,
        name: 'Read Replica',
        description:
            'A read-only copy of the Database. Answers reads at about 20 req/s, billed per second with no charge per operation. Writes fail here: they must go to the Database.',
        gridWidth: 2,
        gridHeight: 2,
        color: '#C3B8F5', // Periwinkle
        icon: 'database-backup',
        ports: [{ cellOffsetX: 0, cellOffsetY: 0, edge: 'west', direction: PortDirection.INPUT }],
        baseProcessingTime: 100,
        maxConcurrency: 2,
        queueSize: 20,
        costPerSecond: 3,
        variableProcessing: true,
    },
};

/**
 * Get service config by type
 */
export function getServiceConfig(type: ServiceType): ServiceTypeConfig {
    return SERVICE_CONFIGS[type];
}

/**
 * Get all service types
 */
export function getAllServiceTypes(): ServiceType[] {
    return Object.values(ServiceType);
}
