import { Component, computed, inject } from '@angular/core';
import {
    Cloud,
    Database,
    DatabaseBackup,
    Globe,
    LucideAngularModule,
    Mail,
    Server,
    Split,
    Trash2,
    X,
    Zap,
} from 'lucide-angular';
import { GameStateService } from '../../core/game/game-state.service';
import {
    AUTOSCALE,
    CACHE_SIZE_ORDER,
    CACHE_SIZES,
    type CacheSize,
    cacheSizeOf,
    getServiceConfig,
    RATE_LIMIT_MAX,
    RATE_LIMIT_MIN,
    ServiceType,
    serviceCostPerSecond,
} from '../../core/game/service-types.config';
import { DEFAULT_TRAFFIC, TickEngineService } from '../../core/game/tick-engine.service';

@Component({
    selector: 'app-service-panel',
    standalone: true,
    imports: [LucideAngularModule],
    templateUrl: './service-panel.component.html',
    styles: [
        `
    .inspector {
      animation: inspector-in 200ms ease-out;
    }
    @keyframes inspector-in {
      from { opacity: 0; transform: translateY(-50%) translateX(8px); }
      to   { opacity: 1; transform: translateY(-50%) translateX(0); }
    }
  `,
    ],
})
export class ServicePanelComponent {
    // ── Injected Services ──────────────────────────────────────────────
    private readonly gameState = inject(GameStateService);
    private readonly tickEngine = inject(TickEngineService);

    // ── Icon references ────────────────────────────────────────────────
    protected readonly XIcon = X;
    protected readonly Trash2Icon = Trash2;

    private readonly icons = {
        cloud: Cloud,
        globe: Globe,
        server: Server,
        database: Database,
        'database-backup': DatabaseBackup,
        zap: Zap,
        mail: Mail,
        split: Split,
    };

    // ── Computed signals ───────────────────────────────────────────────
    protected readonly service = this.gameState.selectedService;
    protected readonly editable = this.gameState.editable;
    protected readonly sandboxMode = this.tickEngine.sandboxMode;
    protected readonly originRps = computed(() => {
        const service = this.service();
        if (!service) return DEFAULT_TRAFFIC.requestsPerSecond;
        return (
            this.tickEngine.trafficOverrides().get(service.id)?.requestsPerSecond ?? DEFAULT_TRAFFIC.requestsPerSecond
        );
    });

    protected readonly config = computed(() => {
        const s = this.service();
        return s ? getServiceConfig(s.type) : null;
    });

    protected readonly iconComponent = computed(() => {
        const cfg = this.config();
        if (!cfg) return Globe;
        const iconName = cfg.icon as keyof typeof this.icons;
        return this.icons[iconName] || Globe;
    });

    protected readonly isCache = computed(() => this.service()?.type === ServiceType.CACHE);
    protected readonly isGateway = computed(() => this.service()?.type === ServiceType.API_GATEWAY);
    protected readonly canAutoscale = computed(
        () => this.service()?.type === ServiceType.REST_SERVICE && this.gameState.autoscaleAvailable(),
    );
    protected readonly autoscaleOn = computed(() => this.service()?.settings?.autoscale === true);
    protected readonly autoscale = AUTOSCALE;
    protected readonly cacheSizes = CACHE_SIZE_ORDER.map((size) => ({ size, ...CACHE_SIZES[size] }));
    protected readonly rateLimitMin = RATE_LIMIT_MIN;
    protected readonly rateLimitMax = RATE_LIMIT_MAX;
    protected readonly cacheSize = computed(() => cacheSizeOf(this.service()?.settings));
    protected readonly rateLimit = computed(() => this.service()?.settings?.rateLimit ?? 0);
    protected readonly costPerSecond = computed(() => {
        const s = this.service();
        return s ? serviceCostPerSecond(s.type, s.settings) : 0;
    });

    protected readonly isOrigin = computed(() => this.service()?.type === ServiceType.ORIGIN);

    protected readonly isLocked = computed(() => {
        const service = this.service();
        return service ? this.gameState.isLocked(service.id) : false;
    });

    protected readonly liveVisual = computed(() => {
        const s = this.service();
        if (!s) return null;
        return this.tickEngine.serviceVisuals().get(s.id) ?? null;
    });

    protected readonly showLiveStats = computed(() => this.tickEngine.running() && this.liveVisual() !== null);

    protected readonly cacheStats = computed(() => this.liveVisual()?.cacheStats ?? null);

    protected readonly showCacheStats = computed(() => this.tickEngine.running() && this.cacheStats() !== null);

    protected readonly cacheHitRate = computed(() => {
        const stats = this.cacheStats();
        if (!stats) return 0;
        const total = stats.hitCount + stats.missCount;
        return total > 0 ? Math.round((stats.hitCount / total) * 100) : 0;
    });

    protected readonly serviceConnections = computed(() => {
        const s = this.service();
        if (!s) return [];
        const connections = this.gameState.connections();
        const services = this.gameState.services();

        return connections
            .filter((c) => c.source.serviceId === s.id || c.target.serviceId === s.id)
            .map((c) => {
                const isSource = c.source.serviceId === s.id;
                const otherId = isSource ? c.target.serviceId : c.source.serviceId;
                const otherService = services.find((svc) => svc.id === otherId);
                return {
                    id: c.id,
                    direction: isSource ? '→' : '←',
                    otherServiceName: otherService ? getServiceConfig(otherService.type).name : 'Unknown',
                };
            });
    });

    // ── Methods ────────────────────────────────────────────────────────
    protected portColor(direction: string): string {
        switch (direction) {
            case 'input':
                return '#22c55e';
            case 'output':
                return '#3b82f6';
            case 'bidirectional':
                return '#f97316';
            default:
                return '#9ca3af';
        }
    }

    protected queueBarColor(): string {
        const visual = this.liveVisual();
        if (!visual) return '#22c55e';
        if (visual.queueRatio > 0.8) return '#ef4444';
        if (visual.queueRatio > 0.5) return '#eab308';
        return '#22c55e';
    }

    protected onClose(): void {
        this.gameState.selectService(null);
    }

    protected onDelete(): void {
        const s = this.service();
        if (s && !this.isLocked()) this.gameState.removeService(s.id);
    }

    protected onDeleteConnection(connectionId: string): void {
        this.gameState.removeConnection(connectionId);
    }

    protected onOriginRpsChange(event: Event): void {
        const service = this.service();
        const input = event.target;
        if (!service || !(input instanceof HTMLInputElement)) return;
        this.tickEngine.setOriginRps(service.id, Number(input.value));
    }

    protected onCacheSize(size: CacheSize): void {
        const service = this.service();
        if (!service) return;
        this.gameState.updateServiceSettings(service.id, { ...service.settings, cacheSize: size });
    }

    protected onToggleRateLimit(event: Event): void {
        const service = this.service();
        const input = event.target;
        if (!service || !(input instanceof HTMLInputElement)) return;
        const { rateLimit: _previous, ...rest } = service.settings ?? {};
        this.gameState.updateServiceSettings(service.id, input.checked ? { ...rest, rateLimit: 50 } : rest);
    }

    protected onToggleAutoscale(event: Event): void {
        const service = this.service();
        const input = event.target;
        if (!service || !(input instanceof HTMLInputElement)) return;
        const { autoscale: _previous, ...rest } = service.settings ?? {};
        this.gameState.updateServiceSettings(service.id, input.checked ? { ...rest, autoscale: true } : rest);
    }

    protected onRateLimitChange(event: Event): void {
        const service = this.service();
        const input = event.target;
        if (!service || !(input instanceof HTMLInputElement)) return;
        const value = Math.min(RATE_LIMIT_MAX, Math.max(RATE_LIMIT_MIN, Math.round(Number(input.value))));
        this.gameState.updateServiceSettings(service.id, { ...service.settings, rateLimit: value });
    }

    protected onSpike(): void {
        const service = this.service();
        if (service) this.tickEngine.spike(service.id);
    }
}
