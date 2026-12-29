import { PaymentsService } from './payments.service';

const dto = { accountName: 'Ada Obi', accountNumber: '0123456789', bankCode: '058', bankName: 'GTBank' };

function setup(current: object | null, paystackWorks: boolean) {
  const answer = (value: object) =>
    paystackWorks ? jest.fn().mockResolvedValue(value) : jest.fn().mockRejectedValue(new Error('no'));
  const upsert = jest.fn().mockResolvedValue({});
  const service = Object.create(PaymentsService.prototype) as PaymentsService;
  Object.assign(service, {
    prisma: { vendorBankAccount: { findUnique: jest.fn().mockResolvedValue(current), upsert } },
    paystackService: {
      createTransferRecipient: answer({ recipient_code: 'RCP_new' }),
      createSubaccount: answer({ subaccount_code: 'ACCT_new' }),
    },
  });
  return { service, upsert, saved: () => upsert.mock.calls[0][0].update };
}

describe('saving a vendor payout account', () => {
  beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('stops paying the old bank when the new one cannot be set up at Paystack', async () => {
    const { service, saved } = setup({ accountNumber: '9999999999', bankCode: '011' }, false);
    await service.saveBankAccount('v1', dto);
    expect(saved()).toMatchObject({ paystackSubaccountCode: null, paystackRecipientCode: null });
  });

  it('keeps working codes when the same account is saved again during an outage', async () => {
    const { service, saved } = setup({ accountNumber: dto.accountNumber, bankCode: dto.bankCode }, false);
    await service.saveBankAccount('v1', dto);
    expect(saved()).not.toHaveProperty('paystackSubaccountCode');
  });

  it('switches to the new codes when Paystack accepts the account', async () => {
    const { service, saved } = setup({ accountNumber: '9999999999', bankCode: '011' }, true);
    await service.saveBankAccount('v1', dto);
    expect(saved()).toMatchObject({ paystackSubaccountCode: 'ACCT_new' });
  });

  it('refuses a number that is not 10 digits', async () => {
    const { service, upsert } = setup(null, true);
    await expect(service.saveBankAccount('v1', { ...dto, accountNumber: '123' })).rejects.toThrow('10-digit');
    expect(upsert).not.toHaveBeenCalled();
  });
});
