import { AgentsService } from './agents.service';
import { ListingsService } from '../listings/listings.service';

// sanitize-html is ESM underneath, which jest here does not load.
jest.mock('../common/utils/sanitize', () => ({
  cleanDescription: (text: string) => text,
}));

// Agency details are no longer asked for at signup, so they arrive later.
describe('agent details filled in after signup', () => {
  const agentUser = (agencyName: string) => ({
    id: 'a1',
    role: 'AGENT',
    agentProfile: { agencyName, businessAddress: '', licenseNumber: null },
  });

  describe('updating the profile', () => {
    let saved: any;
    const service = (holder: { userId: string } | null) =>
      new AgentsService(
        {
          user: {
            findUnique: async () => agentUser(''),
            update: async ({ data }: any) => {
              saved = data.agentProfile.update;
              return { ...agentUser(''), agentProfile: saved };
            },
          },
          agentProfile: { findUnique: async () => holder },
        } as any,
        {} as any,
        {} as any,
      );
    beforeEach(() => (saved = undefined));

    it('saves the agency, address and registration number', async () => {
      const result = await service(null).updateMe('a1', {
        agencyName: ' Obi Homes ',
        businessAddress: 'Lekki',
        licenseNumber: ' RC123 ',
      });
      expect(saved).toEqual({
        agencyName: 'Obi Homes',
        businessAddress: 'Lekki',
        licenseNumber: 'RC123',
      });
      expect(result.agency).toBe('Obi Homes');
    });

    it('stores a blank registration number as null, since it is unique', async () => {
      await service(null).updateMe('a1', { licenseNumber: '  ' });
      expect(saved).toEqual({ licenseNumber: null });
    });

    it('refuses a number another agent holds, but accepts your own', async () => {
      const dto = { licenseNumber: 'RC123' };
      await expect(
        service({ userId: 'a2' }).updateMe('a1', dto),
      ).rejects.toThrow('already registered');
      expect(saved).toBeUndefined();
      await service({ userId: 'a1' }).updateMe('a1', dto);
      expect(saved).toEqual(dto);
    });
  });

  describe('publishing a listing', () => {
    const create = jest.fn(async ({ data }: any) => ({ id: 'l1', ...data }));
    const publish = (agencyName: string) =>
      new ListingsService(
        {
          user: { findUnique: async () => agentUser(agencyName) },
          listing: { findUnique: async () => null, create },
          agentProfile: { update: async () => ({}) },
        } as any,
        { rewrite: (u: string) => u, rewriteMany: (u: string[]) => u } as any,
        { normalizeHeicObjects: async () => undefined } as any,
      ).create('a1', {
        title: 'Two bedroom flat',
        description: 'A bright flat',
        priceNaira: 1000,
        images: [],
        features: [],
      } as any);
    beforeEach(() => create.mockClear());

    it('asks for the agency name first', async () => {
      await expect(publish(' ')).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining('Add your agency name'),
      });
      expect(create).not.toHaveBeenCalled();
    });

    it('publishes for an independent agent', async () => {
      await publish('Independent agent');
      expect(create).toHaveBeenCalledTimes(1);
    });
  });
});
