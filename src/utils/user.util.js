import Joi from 'joi';
const dateFormat = /^\d{4}-\d{2}-\d{2}$/;
import USER_TYPE from '../constants/userTypes.js'; // your user type constant: MERCHANT/CLIENT

const breakPointSchema = Joi.array().items(
  Joi.object({
    amount: Joi.number().required(),
    prices: Joi.array().items(Joi.number()).required(),
  })
);

class UserUtil {
  fetchNotifications = Joi.object().keys({
    page: Joi.number().integer().min(1).optional().default(1),
    limit: Joi.number().integer().min(1).max(100).optional().default(10),
    userId: Joi.number().required().label('user Id'),
    user_type: Joi.string()
      .valid(...Object.values(USER_TYPE))
      .optional(),
  });

  countUnreadNotifications = Joi.object().keys({
    userId: Joi.number().required().label('user Id'),
    user_type: Joi.string()
      .valid(...Object.values(USER_TYPE))
      .optional(),
  });

  verifyHandleUpdatePin = Joi.object().keys({
    NIN: Joi.string().required(),
    role: Joi.string().valid('list', 'rent'),
    userId: Joi.number().integer().required(),
  });

  verifyHandleUploadNinImage = Joi.object().keys({
    userId: Joi.number().integer().required(),
  });

  verifyHandleUpdatePhone = Joi.object({
    userId: Joi.number().integer().required(),
    tel: Joi.string().required(),
    telCode: Joi.string().required(),
  });

  verifyHandleUpdateMerchantProfile = Joi.object().keys({
    userId: Joi.number().required().label('user Id'),
    displayName: Joi.string().optional().label('Display Name'),
    tel: Joi.number().optional().label('Telephone Number'),
    passCode: Joi.string().optional().label('Pass Code'),
    accountStatus: Joi.string()
      .optional()
      .valid('active', 'processing', 'notActive', 'rejected')
      .label('Account Status'),
    deliveryRange: Joi.number().optional().label('Delivery Range'),
    notificationAllowed: Joi.boolean().optional().label('Notification Allowed'),
    disableAccount: Joi.boolean().optional().label('Disable Account'),
  });

  verifyHandleUpdateProfile = Joi.object({
    userId: Joi.number().required().label('user Id'),
    role: Joi.string().required().valid('user'),
    describeYou: Joi.string().optional(),
    firstName: Joi.string().optional().label('First Name'),
    lastName: Joi.string().optional().label('Last Name'),
    tel: Joi.number().optional().label('Telephone Number'),
    telCode: Joi.string().optional().label('Telephone Code'),
    dateOfBirth: Joi.string().optional().label('Date of Birth'),
    lat: Joi.string().optional(),
    lng: Joi.string().optional(),
    deviceType: Joi.string().optional(),
    settlementAccount: Joi.string().optional(),
    bankCode: Joi.string().optional(),
    bankName: Joi.string().optional(),
    deviceIp: Joi.string().optional(),
    about: Joi.string()
      .optional()
      .label('Information about your self and building'),
    country: Joi.string().optional().label('Country'),
    state: Joi.string().optional().label('State'),
    image: Joi.object({
      size: Joi.number().positive().less(3000000).optional(),
    }).optional(),
  });

  validateHandleInitiateNINVerify = Joi.object().keys({
    NIN: Joi.string().required(),
    userId: Joi.number().integer().required(),
  });
  validateHandleValidateNIN = Joi.object().keys({
    otpCode: Joi.number().required(),
    role: Joi.string(),
    userId: Joi.number().integer().required(),
  });

  verifyHandleSetPin = Joi.object({
    userId: Joi.number().required(),
    passCode: Joi.number().required(),
  });

  verifyHandleUpdateToken = Joi.object({
    userId: Joi.number().required(),
    fcmToken: Joi.string().required(),
  });

  verifyHandleEnterPassCode = Joi.object({
    userId: Joi.number().required(),
    passCode: Joi.number().required(),
  });

  verifyHandleSignupMerchant = Joi.object({
    userId: Joi.number().required().label('User ID'),
    displayname: Joi.string().required().label('Display Name'),
    nin: Joi.string().required().label('nin'),
    ninName: Joi.string().required(),
  });
  verifyHandleGetMyMerchant = Joi.object({
    userId: Joi.number().required().label('User ID'),
  });

  verifyHandleCreateMerchantAds = Joi.object({
    userId: Joi.number().integer().required(),
    minAmount: Joi.number().integer().min(0).required(),
    maxAmount: Joi.number().integer().min(Joi.ref('minAmount')).required(),
    pricePerThousand: Joi.array()
      .items(
        Joi.object({
          amount: Joi.number().required(), // Adjust the field name to match your JSON object
          charge: Joi.number().min(0).required(), // Adjust the field name to match your JSON object
        })
      )
      .min(1)
      .required(),
  });

  verifyHandleGenerateAccountVirtual = Joi.object({
    userId: Joi.number().integer().required(),
    amount: Joi.number().integer().min(0).required(),
    type: Joi.string().valid('fundWallet', 'order').required(),
    userId2: Joi.when('type', {
      is: 'order',
      then: Joi.number().integer().required(),
      otherwise: Joi.number().integer().allow(null),
    }),
    orderAmount: Joi.number().integer().min(0).optional(),
  });

  verifyHandleGetGeneralTransactionHistory = Joi.object({
    userId: Joi.number().integer().required(),
    limit: Joi.number().integer().optional(),
    offset: Joi.number().integer().optional(),
    startDate: Joi.string()
      .optional()
      .pattern(dateFormat)
      .message('startDate must be in the format YYYY-MM-DD'),
    endDate: Joi.string()
      .optional()
      .pattern(dateFormat)
      .message('endDate must be in the format YYYY-MM-DD'),
  });

  verifyHandleGetMyOrderDetails = Joi.object({
    userId: Joi.number().integer().required(),
    orderId: Joi.number().integer().required(),
    userType: Joi.string().required().valid('client', 'merchant'),
  });
  verifyHandleSetMerchantAccountStatus = Joi.object({
    userId: Joi.number().integer().required(),
    accountStatus: Joi.string().valid('active', 'notActive').required(),
  });
  verifyGenerateAgoraToken = Joi.object({
    channelName: Joi.string().required(),
    uid: Joi.number().integer().optional(),
    userId: Joi.number().optional(),
  });
  verifyHandleGetProfileInformation = Joi.object({
    userId: Joi.number().integer().required(),
  });
  verifyHandleGetMyRangeLimit = Joi.object({
    userId: Joi.number().integer().required(),
  });
  verifyHandleDashBoardStatistic = Joi.object({
    userId: Joi.number().integer().required(),
    // orderId: Joi.number().integer().required(),
    // type: Joi.string().required(),
  });
  verifyHandleSubmitComplain = Joi.object({
    userId: Joi.number().integer().required(),
    orderId: Joi.number().integer().required(),
    type: Joi.string().required(),
  });
  verifyHandleGetMyAds = Joi.object({
    userId: Joi.number().integer().required(),
  });
  verifyHandleSetMerchantAccountStatus = Joi.object({
    userId: Joi.number().integer().required(),
    markVerification: Joi.string()
      .valid('NinVerified', 'FaceVerified', 'DisplayNameMerchantSet')
      .required(),
  });
  verifyHandleSetWithdrawalBank = Joi.object({
    userId: Joi.number().integer().required(),
    settlementAccount: Joi.string().required(),
    bankCode: Joi.string().required(),
    bankName: Joi.string().required(),
    accountName: Joi.string().required(),
    sessionId: Joi.string().required(),
  });

  verifyHandleGetBank = Joi.object({
    userId: Joi.number().integer().required(),
    orderId: Joi.number().integer().required(),
    type: Joi.string().required(),
  });

  verifyHandleGetUsers = Joi.object({
    userId: Joi.number().integer().required(),
    type: Joi.string().required(),
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
    search: Joi.string().allow('', null).optional(), // name, email, tel
    accountStatus: Joi.string()
      .valid('Active', 'Disabled')
      .allow('', null)
      .optional(),
    isOnline: Joi.boolean().allow(null).optional(),
    merchantActivated: Joi.boolean().allow(null).optional(),
    isEmailValid: Joi.boolean().allow(null).optional(),
    country: Joi.string().allow('', null).optional(),
    isEmailValid: Joi.boolean().allow(null).optional(),
    isEmailVerified: Joi.boolean().allow(null).optional(),
  });

  verifyHandleGetUsersData = Joi.object({
    userId: Joi.number().integer().required(),
  });
  verifyHandleNameEnquiry = Joi.object({
    userId: Joi.number().integer().required(),
    bankCode: Joi.number().required(),
    accountNumber: Joi.string().required(),
  });

  verifyHandleManageBreakPoint = Joi.object({
    userId: Joi.number().required(),
    breakPoint: Joi.array().items(
      Joi.object({
        amount: Joi.number().required(),
        prices: Joi.array().items(Joi.number()).required(),
      })
    ),
  });

  verifyHandleGetAdmins = Joi.object({
    userId: Joi.number().integer().required(),
    //  type: Joi.string().valid('admin', 'superAdmin').required(),
  });

  verifyHandleGetdefaultAds = Joi.object({
    userId: Joi.number().integer().required(),
  });

  verifyHandleGetMerchantProfile = Joi.object({
    userId: Joi.number().integer().required(),
  });

  verifyHandleSubmitUserMessage = Joi.object({
    userId: Joi.number().integer().required(),
    message: Joi.string().required(),
    title: Joi.string().required(),
    complaintType: Joi.string().required(),
    orderId: Joi.number().integer().optional(),
  });

  verifyHandleUpdateComplainStatus = Joi.object({
    userId: Joi.number().integer().required(),
    complaintId: Joi.number().integer().required(),
    status: Joi.string(),
    view: Joi.string(),
  });

  verifyHandleGetChargeSummary = Joi.object({
    userId: Joi.number().integer().required(),
    userId2: Joi.number().integer().required(),
    amount: Joi.number().integer().required(),
  });

  verifyHandleGetMerchantInformation = Joi.object({
    userId: Joi.number().integer().required(),
    userId2: Joi.number().integer().required(),
  });

  verifyHandleMakeOrderPayment = Joi.object({
    userId: Joi.number().integer().required(),
    userId2: Joi.number().integer().required(),
    amount: Joi.number().integer().required(),
    amountOrder: Joi.number().required(),
  });

  verifyHandleUpdateAdmin = Joi.object({
    userId: Joi.number().integer().required(),
    emailAddress: Joi.string().email().required(),
    password: Joi.string().required(),
    firstName: Joi.string().required(),
    lastName: Joi.string().required(),
    privilege: Joi.string().valid('admin', 'superAdmin').required(),
  });

  verifyHandleUpdateSettings = Joi.object({
    userId: Joi.number().integer().required(),

    callbackUrl: Joi.string().uri().optional().label('Callback URL'),

    distanceThreshold: Joi.number().integer().min(1).optional(),

    validFor: Joi.number().integer().min(1).optional(),

    maxOrderPerMerchant: Joi.number().integer().min(1).optional(),

    gateWayEnvironment: Joi.string().valid('sandBox', 'live').optional(),

    activeGateway: Joi.string().optional(),

    isMatchRunning: Joi.boolean().optional(),

    tiers: Joi.array()
      .items(
        Joi.object({
          name: Joi.string().required(),
          maxAmount: Joi.number().required(),
          maxTransfersPerDay: Joi.number().required(),
          uniqueNumber: Joi.number().required(),
          country: Joi.string().required(),
        })
      )
      .optional(),

    defaultAds: Joi.array()
      .items(
        Joi.object({
          amount: Joi.number().required(),
          charge: Joi.number().required(),
        })
      )
      .optional(),

    gatewayService: Joi.array()
      .items(
        Joi.object({
          amount: Joi.number().required(),
          charge: Joi.number().required(),
        })
      )
      .optional(),

    serviceCharge: Joi.array()
      .items(
        Joi.object({
          amount: Joi.number().required(),
          charge: Joi.number().required(),
        })
      )
      .optional(),

    gatewayList: Joi.array().items(Joi.string()).optional(),

    // Special Withdrawal Settings
    specialWithdrawalEnabled: Joi.boolean().optional(),
    defaultTransportationPricePerMeter: Joi.number().min(0).optional(),
    specialWithdrawalCompanyChargePercentage: Joi.number().min(0).max(100).optional(),
    specialWithdrawalChargeBearer: Joi.string().valid('Customer', 'Merchant', 'Both').optional(),
    specialWithdrawalDefaultCurrency: Joi.string().optional(),
  }).min(2); // userId + at least one field

  verifyHandleUpdateCallbackUrl = Joi.object({
    callbackUrl: Joi.string().uri().required().label('Callback URL'),
  });

  verifyHandleToggleVerification = Joi.object({
    userId: Joi.number().required(),
    field: Joi.string()
      .valid(
        'isDisplayNameMerchantSet',
        'isFaceVerified',
        'isninImageVerified',
        'isNinVerified'
      )
      .required(),
    value: Joi.boolean().required(),
  });

  verifyHandleCreateAdmin = Joi.object({
    userId: Joi.number().integer().required(),
    emailAddress: Joi.string().email().required(),
    password: Joi.string().required(),
    firstName: Joi.string().required(),
    lastName: Joi.string().required(),
    privilege: Joi.string().valid('admin', 'superAdmin').required(),
  });

  verifyHandleGetUserProfile = Joi.object({
    userId: Joi.number().integer().required(),
  });

  verifyHandleGetUserOrders = Joi.object({
    userId: Joi.number().integer().required(),
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
    status: Joi.string()
      .valid('pending', 'inProgress', 'completed', 'cancelled', 'rejected')
      .allow('', null)
      .optional(),
    userType: Joi.string().valid('client', 'merchant').default('client'),
  });

  verifyHandleToggleUserAccount = Joi.object({
    userId: Joi.number().integer().required(), // admin
    targetUserId: Joi.number().integer().required(), // user being acted on
    action: Joi.string().valid('activate', 'suspend').required(),
  });

  verifyHandleToggleWithdrawal = Joi.object({
    userId: Joi.number().integer().required(),
    targetUserId: Joi.number().integer().required(),
    allow: Joi.boolean().required(),
  });

  verifyHandleSubmitNoMerchantFound = Joi.object({
    userId: Joi.number().integer().required(),
    message: Joi.string().min(5).max(500).required(),
    orderId: Joi.number().integer().allow(null).optional(),
  });

  verifyHandleGetComplaints = Joi.object({
    userId: Joi.number().integer().required(),
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
    search: Joi.string().allow('', null).optional(),
    status: Joi.string()
      .valid('open', 'inProgress', 'resolved', 'dismissed')
      .allow('', null)
      .optional(),
    view: Joi.string().valid('seen', 'unseen').allow('', null).optional(),
    complaintType: Joi.string()
      .valid('transaction', 'user', 'service', 'noMerchantFound')
      .allow('', null)
      .optional(),
  });

  verifyHandleDeleteUserAccount = Joi.object({
    userId: Joi.number().integer().required(),
    targetUserId: Joi.number().integer().required(),
  });

  verifyHandleGetUserTransactions = Joi.object({
    userId: Joi.number().integer().required(),
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
    type: Joi.string()
      .valid('order', 'fundWallet', 'withdrawal')
      .allow('', null)
      .optional(),
    startDate: Joi.date().allow(null).optional(),
    endDate: Joi.date().allow(null).optional(),
  });

  verifyHandleUpdateMerchantStatus = Joi.object({
    userId: Joi.number().integer().required(),
    accountStatus: Joi.string()
      .valid('active', 'processing', 'notActive', 'rejected', 'suspended')
      .required(),
  });

  verifyHandleGetTransactionHistory = Joi.object({
    userId: Joi.number().integer().required(),
    limit: Joi.number().integer().optional(),
    startDate: Joi.string()
      .optional()
      .pattern(dateFormat)
      .message('startDate must be in the format YYYY-MM-DD'),
    endDate: Joi.string()
      .optional()
      .pattern(dateFormat)
      .message('endDate must be in the format YYYY-MM-DD'),
  });

  verifyHandleGetOrderStatistic = Joi.object({
    userId: Joi.number().integer().required(),
  });

  verifyHandleGetOrderStatistic = Joi.object({
    userId: Joi.number().integer().required(),
  });

  verifyHandleWhoIAm = Joi.object({
    userId: Joi.number().integer().required(),
  });

  verifyHandleOrderAcceptOrCancel = Joi.object({
    userId: Joi.number().integer().required(),
    orderId: Joi.number().integer().required(),
    type: Joi.string().required(),
    reason: Joi.string().optional(),
  });

  verifyHandleHasMerchantAds = Joi.object({
    userId: Joi.number().integer().required(),
  });

  verifyHandleGetPendingOrders = Joi.object({
    userId: Joi.number().integer().required(),
  });

  verifyHandleverifyCompleteOrder = Joi.object({
    userId: Joi.number().integer().required(),
    orderId: Joi.number().integer().required(),
    hash: Joi.string().required(),
  });

  verifyHandleGetTransactionHistoryOrder = Joi.object({
    userId: Joi.number().integer().required(),
    startDate: Joi.date().optional().label('Start Date').iso(),
    endDate: Joi.date().optional().label('End Date').iso(),
  });
  verifyHandleGetChatHistory = Joi.object({
    userId: Joi.number().integer().required(),
    orderId: Joi.number().integer().required(),
    userType: Joi.string().valid('client', 'merchant').required(),
  });
  verifyHandleGetMyOrders = Joi.object({
    userId: Joi.number().integer().required(),
    type: Joi.string().required().valid('active', 'completed', 'all'),
    userType: Joi.string().valid('client', 'merchant').required(),
  });
  handleverifyCompleteOrder = Joi.object({
    userId: Joi.number().integer().required(),
    type: Joi.string().required(),
    userType: Joi.string().valid('client', 'merchant').required(),
  });

  verifyHandleUpdateVerificationSettings = Joi.object({
    ninVerificationEnabled: Joi.boolean().optional(),
    ninImageUploadEnabled: Joi.boolean().optional(),
    nameVerificationEnabled: Joi.boolean().optional(),
    faceVerificationEnabled: Joi.boolean().optional(),
  }).min(1);

  verifyHandleInitiateWithdrawal = Joi.object({
    userId: Joi.number().required(),
    amount: Joi.number().positive().min(100).required(),
  });

  verifyHandleVerifyWithdrawalOtp = Joi.object({
    userId: Joi.number().required(),
    otp: Joi.number().required(),
    csrfToken: Joi.string().required(),
    withdrawalToken: Joi.string().required(),
  });

  verifyHandleConfirmTransfer = Joi.object({
    userId: Joi.number().required(),
    transactionId: Joi.string().required(),
  });

  validateCancelTransaction = Joi.object().keys({
    transactionId: Joi.string().required(),
    userId: Joi.number().integer().required(),
  });

  // ─── SPECIAL WITHDRAWAL VALIDATIONS ─────────────────────────────────

  verifyHandleUpdateSpecialWithdrawalSettings = Joi.object({
    userId: Joi.number().integer().required(),
    specialWithdrawalEnabled: Joi.boolean().optional(),
    defaultTransportationPricePerMeter: Joi.number().min(0).optional(),
    specialWithdrawalCompanyChargePercentage: Joi.number()
      .min(0)
      .max(100)
      .optional(),
    specialWithdrawalChargeBearer: Joi.string()
      .valid('Customer', 'Merchant', 'Both')
      .optional(),
    specialWithdrawalDefaultCurrency: Joi.string().optional(),
  }).min(2); // userId + at least one field

  verifyHandleCreateDenomination = Joi.object({
    userId: Joi.number().integer().required(),
    value: Joi.number().integer().positive().required(),
    currency: Joi.string().optional().default('NGN'),
    isEnabled: Joi.boolean().optional().default(true),
  });

  verifyHandleUpdateDenomination = Joi.object({
    userId: Joi.number().integer().required(),
    denominationId: Joi.number().integer().required(),
    value: Joi.number().integer().positive().optional(),
    currency: Joi.string().optional(),
    isEnabled: Joi.boolean().optional(),
  });

  verifyHandleDeleteDenomination = Joi.object({
    userId: Joi.number().integer().required(),
    denominationId: Joi.number().integer().required(),
  });

  verifyHandleUpdateMerchantSWProfile = Joi.object({
    userId: Joi.number().integer().required(),
    isEnabled: Joi.boolean().optional(),
    minWithdrawalAmount: Joi.number().integer().min(0).optional(),
    maxWithdrawalAmount: Joi.number().integer().min(0).optional(),
    autoAccept: Joi.boolean().optional(),
    isOnline: Joi.boolean().optional(),
  });

  verifyHandleUpdateMerchantDenominationCharges = Joi.object({
    userId: Joi.number().integer().required(),
    charges: Joi.array()
      .items(
        Joi.object({
          denominationId: Joi.number().integer().required(),
          charge: Joi.number().integer().min(0).required(),
          amountPerBundle: Joi.number().integer().positive().required(),
        })
      )
      .min(1)
      .required(),
  });

  verifyHandleGetSpecialWithdrawalQuotation = Joi.object({
    userId: Joi.number().integer().required(),
    merchantId: Joi.number().integer().required(),
    denominationId: Joi.number().integer().required(),
    bundleCount: Joi.number().integer().min(1).required(),
    deliveryLat: Joi.string().optional(),
    deliveryLng: Joi.string().optional(),
  });

  verifyHandleCreateSpecialWithdrawalRequest = Joi.object({
    userId: Joi.number().integer().required(),
    merchantId: Joi.number().integer().required(),
    denominationId: Joi.number().integer().required(),
    bundleCount: Joi.number().integer().min(1).required(),
    deliveryLat: Joi.string().optional(),
    deliveryLng: Joi.string().optional(),
    deliveryAddress: Joi.string().optional(),
  });

  verifyHandleSpecialWithdrawalRequestAction = Joi.object({
    userId: Joi.number().integer().required(),
    requestId: Joi.number().integer().required(),
    action: Joi.string()
      .valid('accept', 'reject', 'cancel', 'complete')
      .required(),
    // For 'complete': provide either hash (QR scan) or otp (fallback)
    hash: Joi.string().optional(),
    otp: Joi.string().optional(),
    reason: Joi.string().optional(),
  });

  verifyHandleGetSpecialWithdrawalRequests = Joi.object({
    userId: Joi.number().integer().required(),
    role: Joi.string().valid('client', 'merchant', 'admin').required(),
    status: Joi.string()
      .valid(
        'pending',
        'accepted',
        'completed',
        'cancelled',
        'rejected'
      )
      .optional(),
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
    startDate: Joi.date().optional(),
    endDate: Joi.date().optional(),
  });

  verifyHandleDiscoverSpecialWithdrawalMerchants = Joi.object({
    userId: Joi.number().integer().required(),
    bundleCount: Joi.number().integer().min(1).default(1),
    denominationId: Joi.number().integer().optional(),
    denominationValue: Joi.number().integer().optional(),
    deliveryLat: Joi.string().optional(),
    deliveryLng: Joi.string().optional(),
  }).or('denominationId', 'denominationValue');

  verifyHandleAdminUpdateMerchantSWStatus = Joi.object({
    userId: Joi.number().integer().required(),
    merchantId: Joi.number().integer().required(),
    serviceStatus: Joi.string()
      .valid('Pending', 'Active', 'Suspended', 'Disabled')
      .required(),
  });

  verifyHandleGetSpecialChargeDetails = Joi.object({
    userId: Joi.number().integer().optional(),
    amount: Joi.number().positive().optional(),
  });

  verifyHandleGetTransportationChargePerMeter = Joi.object({
    userId: Joi.number().integer().optional(),
    distanceInMeters: Joi.number().positive().optional(),
    distance: Joi.number().positive().optional(),
  });



  testHandleInitiateNINVerify = Joi.object().keys({
    type: Joi.string().valid('NIN', 'BVN').default('NIN'),
    number: Joi.string().required(),
    debitAccountNumber: Joi.string().optional().allow('', null),
    async: Joi.boolean().default(false),
  });

  testHandleVerifyNIN = Joi.object().keys({
    identityId: Joi.string().required(),
    type: Joi.string().valid('NIN', 'BVN').default('NIN'),
    otp: Joi.string().required(),
  });

  verifyHandleCreditUser = Joi.object({
    userId: Joi.number().integer().optional(),
    emailAddress: Joi.string().email().optional(),
    amount: Joi.number().positive().required(),
    durationHours: Joi.number().positive().optional().default(48),
    narration: Joi.string().optional().default('Promotional credit (valid for 48 hours)'),
    adminId: Joi.number().integer().optional(),
  }).or('userId', 'emailAddress');

  verifyHandleRemoveCredit = Joi.object({
    userId: Joi.number().integer().optional(),
    emailAddress: Joi.string().email().optional(),
    creditId: Joi.number().integer().optional(),
    amount: Joi.number().positive().optional(),
    reason: Joi.string().optional().default('Admin removed promotional credit'),
    adminId: Joi.number().integer().optional(),
  }).or('userId', 'emailAddress');

  verifyHandleGetPromoCredits = Joi.object({
    userId: Joi.number().integer().optional(),
    status: Joi.string().valid('active', 'used', 'expired', 'revoked', 'all').optional().default('all'),
    page: Joi.number().integer().min(1).optional().default(1),
    limit: Joi.number().integer().min(1).max(100).optional().default(20),
  });
}

export default new UserUtil();
