import { Injectable } from '@nestjs/common';
import { DatabaseService } from './database.service.js';

@Injectable()
export class CidrRepository {
  public constructor(private readonly database: DatabaseService) {}

  public async matchesAny(ip: string, cidrs: readonly string[]): Promise<boolean> {
    if (cidrs.length === 0) return true;
    const result = await this.database.query<{ matches: boolean }>(
      'SELECT $1::inet <<= ANY($2::inet[]) AS matches',
      [ip, cidrs],
    );
    return result.rows[0]?.matches === true;
  }

  public async matchesOrganizationApiPolicy(
    organizationId: string,
    ip: string,
  ): Promise<{ readonly configured: boolean; readonly matches: boolean }> {
    const result = await this.database.query<{ configured: boolean; matches: boolean }>(
      `SELECT EXISTS(
                SELECT 1 FROM ip_allowlist_entries
                 WHERE organization_id = $1 AND applies_to_api AND enabled
              ) AS configured,
              EXISTS(
                SELECT 1 FROM ip_allowlist_entries
                 WHERE organization_id = $1 AND applies_to_api AND enabled
                   AND $2::inet <<= cidr
              ) AS matches`,
      [organizationId, ip],
    );
    return result.rows[0] ?? { configured: false, matches: false };
  }
}
