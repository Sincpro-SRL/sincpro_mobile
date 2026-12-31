import { type ChangeFeed, processChanges } from "@sincpro/client-framework";

export interface DocumentChanges {
  model: string;
  feed?: ChangeFeed;
}

export class PendingChanges {
  private readonly feeds = new Map<ChangeFeed, Map<string, Set<string>>>();

  add(target: DocumentChanges | undefined, uuid: string) {
    if (!target) return;
    const { model, feed = processChanges } = target;
    const models = this.feeds.get(feed) ?? new Map<string, Set<string>>();
    const keys = models.get(model) ?? new Set<string>();
    keys.add(uuid);
    models.set(model, keys);
    this.feeds.set(feed, models);
  }

  publish() {
    for (const [feed, models] of this.feeds) {
      feed.announce({
        operation: "mobile.CommitDocuments",
        entities: [...models.keys()],
        keys: Object.fromEntries(Array.from(models, ([model, ids]) => [model, [...ids]])),
      });
    }
    this.feeds.clear();
  }
}
