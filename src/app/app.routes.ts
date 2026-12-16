import type { Routes } from '@angular/router';
import { HomePageComponent } from './features/home/home-page.component';

/** The home page loads with the app; each game mode loads when the player opens it */
export const routes: Routes = [
    { path: '', component: HomePageComponent },
    {
        path: 'tutorial',
        loadComponent: () => import('./features/tutorial/tutorial-page.component').then((m) => m.TutorialPageComponent),
    },
    {
        path: 'sandbox',
        loadComponent: () => import('./features/sandbox/sandbox-page.component').then((m) => m.SandboxPageComponent),
    },
    {
        path: 'challenges',
        loadComponent: () =>
            import('./features/challenges/challenges-page.component').then((m) => m.ChallengesPageComponent),
    },
    {
        path: 'challenges/:id',
        loadComponent: () =>
            import('./features/challenges/challenge-page.component').then((m) => m.ChallengePageComponent),
    },
    {
        path: 'editor',
        loadComponent: () => import('./features/editor/editor-page.component').then((m) => m.EditorPageComponent),
    },
    { path: '**', redirectTo: '' },
];
