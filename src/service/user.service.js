import {
  User,
  EmailandTelValidation,
  Setting,
  Mymatch,
  MerchantProfile,
  MerchantAds,
  Orders,
  Chat,
  Transaction,
  Complaint,
  NinOtp,
  Admin,
  SpecialWithdrawalDenomination,
  MerchantSpecialWithdrawalProfile,
  MerchantDenominationCharge,
  UserPromoCredit,
} from '../db/models/index.js';
import db from '../db/index.js';
import userUtil from '../utils/user.util.js';
import authService from '../service/auth.service.js';
import bcrypt from 'bcrypt';
import serverConfig from '../config/server.js';
import { json, Op, Sequelize, where } from 'sequelize';
import mailService from '../service/mail.service.js';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { addMonths, format } from 'date-fns';
import { fn, col, literal } from 'sequelize';
import axios from 'axios';
import { loadActiveGateway } from '../utils/gatewayLoader.js';
import { getSocketInstance } from '../utils/socketUtils.js';
import NotificationServicePush from '../service/push.service.js';
import fs from 'fs';
import path from 'path';
import { customAlphabet } from 'nanoid';
import { google } from 'googleapis';
import { oAuth2Client } from '../auth/oauthClient.js';
import event from '../constants/notificationEvents.js';
import user_type from '../constants/userTypes.js';
import pkg from 'agora-token';
//import authService from './auth.service.js';
const { RtcTokenBuilder, RtcRole } = pkg;
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const getNanoid = (length) => customAlphabet(ALPHABET, length);

import {
  NotFoundError,
  ConflictError,
  BadRequestError,
  SystemError,
} from '../errors/index.js';
import NotificationService from './notification.service.js';
//import { setTimeout } from 'timers/promises';

class UserService extends NotificationServicePush {
  EmailandTelValidationModel = EmailandTelValidation;
  UserModel = User;
  SettingModel = Setting;
  MerchantProfileModel = MerchantProfile;
  MymatchModel = Mymatch;
  MerchantAdsModel = MerchantAds;
  ChatModel = Chat;
  TransactionModel = Transaction;
  OrdersModel = Orders;
  ComplaintModel = Complaint;
  NinOtpModel = NinOtp;
  AdminModel = Admin;
  SpecialWithdrawalDenominationModel = SpecialWithdrawalDenomination;
  MerchantSpecialWithdrawalProfileModel = MerchantSpecialWithdrawalProfile;
  MerchantDenominationChargeModel = MerchantDenominationCharge;
  UserPromoCreditModel = UserPromoCredit;

  #lastGeoRequestTime = 0;
  #GEO_RATE_LIMIT_MS = 1500;

  constructor() {
    super();
    this.gateway;
    this.validFor;
    this.callbackUrl;
    this.notificationService = new NotificationService();
    // this.authServiceClass = authService;
    // this.getRouteSummary(-74.044502, 40.689247, -73.98513, 40.758896);

    // Run sweep of stale promotional credits every 5 minutes
    setInterval(() => {
      this.expireAllStalePromoCredits().catch((err) =>
        console.error('[UserService] Stale promo credit sweep error:', err)
      );
    }, 5 * 60 * 1000);
  }
  async loadGateWay(alternativeGateway) {
    const Setting = await this.SettingModel.findByPk(1);
    this.gateway = await loadActiveGateway(
      alternativeGateway || Setting.activeGateway
    );

    this.validFor = Setting.validFor;
    this.callbackUrl = Setting.callbackUrl;
  }

  async #waitGeoRateLimit() {
    const elapsed = Date.now() - this.#lastGeoRequestTime;
    if (elapsed < this.#GEO_RATE_LIMIT_MS) {
      await new Promise((r) =>
        setTimeout(r, this.#GEO_RATE_LIMIT_MS - elapsed)
      );
    }
  }

  async handleUpdatePin(data, file) {
    let { userId, role, image, ...updateData } =
      await userUtil.verifyHandleUpdatePin.validateAsync(data);
    try {
    } catch (error) {
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleUpdatePhone(data) {
    const { userId, tel, telCode } =
      await authUtil.verifyHandleUpdatePhone.validateAsync(data);

    const user = await this.UserModel.findOne({ where: { id: userId } });

    if (!user) throw new NotFoundError('User not found');

    try {
      await user.update({ tel, telCode });

      const updatedUser = await this.UserModel.findOne({
        where: { id: userId },
      });

      return updatedUser;
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async checkStalePendingTransactions() {
    try {
      const cutoff = new Date(Date.now() - 20 * 60 * 1000); // 20 minutes ago

      const [updatedCount] = await this.TransactionModel.update(
        {
          paymentStatus: 'cancelled',
          declinedAt: new Date(),
        },
        {
          where: {
            paymentStatus: 'pending',
            transactionType: ['withdrawal', 'fundwallet'],
            createdAt: { [Op.lt]: cutoff },
          },
        }
      );

      if (updatedCount > 0) {
        console.log(
          `[StaleTxn] Marked ${updatedCount} stale pending transactions as cancelled`
        );
      }
    } catch (error) {
      console.error('[StaleTxn] Error marking stale transactions:', error);
    }
  }

  async handleUploadNinImage(data, file) {
    let { userId } = await userUtil.verifyHandleUploadNinImage.validateAsync(
      data
    );

    try {
      let ninImageUrl = '';

      if (file) {
        const { path: filePath, originalname, mimetype } = file;

        const uploadResult = await this.uploadToDrive(
          filePath,
          originalname,
          mimetype
        );

        ninImageUrl = uploadResult.webViewLink;
      }

      const UserModelResult = await this.UserModel.findByPk(userId);

      if (!UserModelResult) {
        throw new NotFoundError('User not found');
      }

      if (file) {
        await UserModelResult.update({
          ninImage: ninImageUrl,
          isninImageVerified: true,
        });
      }
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleUpdateMerchantProfile(data, file) {
    let { userId, role, ...updateData } =
      await userUtil.verifyHandleUpdateMerchantProfile.validateAsync(data);
    const userModelResult = await this.UserModel.findByPk(userId);

    if (updateData.displayName) {
      updateData.displayName = updateData.displayName
        .toLowerCase()
        .replace(/(?:^\w|\s\w)/g, (match) => match.toUpperCase());
    }
    try {
      let imageUrl = '';
      if (file) {
        const { path: filePath, originalname, mimetype } = file;
        const data = await this.uploadToDrive(filePath, originalname, mimetype);

        imageUrl = data.webViewLink;
        /*
      res.send({
        message: 'File uploaded successfully!',
        publicLink: data.webContentLink,
        drivePreview: data.webViewLink,
      });
*/

        /*
        if (serverConfig.NODE_ENV == 'production') {
          imageUrl = serverConfig.DOMAIN + file.path.replace('/home', '');
        } else if (serverConfig.NODE_ENV == 'development') {
          imageUrl = serverConfig.DOMAIN + file.path.replace('public', '');
        }*/
      }

      const MerchantProfileModelResult =
        await this.MerchantProfileModel.findOne({
          where: { userId: userId },
        });

      if (!MerchantProfileModelResult) {
        await this.MerchantProfileModel.create({
          userId: userId,
          accountTier: 1,
          ...updateData,
        });
      } else {
        if (file) {
          await MerchantProfileModelResult.update({ updateData, imageUrl });
          userModelResult.update({ isFaceVerified: true });
        } else {
          await MerchantProfileModelResult.update(updateData);
        }
      }

      if (updateData.displayName) {
        userModelResult.update({ isDisplayNameMerchantSet: true });
      }

      if (updateData.accountStatus) {
        console.log('updateData', updateData.accountStatus);
        await MerchantProfileModelResult.update({
          accountStatus: updateData.accountStatus,
        });
      }

      if (updateData.deliveryRange) {
        await MerchantProfileModelResult.update({
          deliveryRange: updateData.deliveryRange,
        });
      }
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleUpdateProfile(data, file) {
    let { userId, role, image, ...updateData } =
      await userUtil.verifyHandleUpdateProfile.validateAsync(data);

    if (updateData.tel) {
      const existingUser = await this.UserModel.findOne({
        where: { tel: updateData.tel },
      });

      if (existingUser && existingUser.id !== userId) {
        throw new ConflictError('Phone number is already in use');
      }
    }

    try {
      let imageUrl = '';
      let imageUrlUpdated = false;
      if (file) {
        const { path: filePath, originalname, mimetype } = file;
        const data = await this.uploadToDrive(filePath, originalname, mimetype);

        imageUrl = data.webViewLink;
        imageUrlUpdated = true;

        /*
        if (serverConfig.NODE_ENV == 'production') {
          imageUrl = serverConfig.DOMAIN + file.path.replace('/home', '');
        } else if (serverConfig.NODE_ENV == 'development') {
          imageUrl = serverConfig.DOMAIN + file.path.replace('public', '');
        }*/
      }

      const UserModelResult = await this.UserModel.findByPk(userId);

      // Only reset cached state if coordinates moved > 100m (or state is missing/'Unknown')
      if (
        (updateData.lat && updateData.lat !== UserModelResult.lat) ||
        (updateData.lng && updateData.lng !== UserModelResult.lng)
      ) {
        const prevLat = parseFloat(UserModelResult.lat);
        const prevLng = parseFloat(UserModelResult.lng);
        const nextLat = parseFloat(updateData.lat ?? UserModelResult.lat);
        const nextLng = parseFloat(updateData.lng ?? UserModelResult.lng);
        const moved =
          Number.isFinite(prevLat) &&
            Number.isFinite(prevLng) &&
            Number.isFinite(nextLat) &&
            Number.isFinite(nextLng)
            ? this._haversineDistance(prevLat, prevLng, nextLat, nextLng)
            : Infinity;

        if (
          moved > 100 ||
          !UserModelResult.state ||
          UserModelResult.state === 'Unknown'
        ) {
          updateData.state = null;
        }
      }

      if (file) {
        await UserModelResult.update({
          imageUrl: imageUrl,
          ...updateData,
          imageUrlUpdated,
        });
      } else {
        await UserModelResult.update(updateData /*{ where: { id: userId } }*/);
      }
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleUploadImageGoogleDrive(data, file) {
    try {
      const { path: filePath, originalname, mimetype } = file;
      const data = await this.uploadToDrive(filePath, originalname, mimetype);

      res.send({
        message: 'File uploaded successfully!',
        publicLink: data.webContentLink,
        drivePreview: data.webViewLink,
      });
    } catch (err) {
      console.error('Upload error:', err);
      res.status(500).send('Upload failed');
    }
  }

  /*
  async uploadToDrive(filePath, fileName, mimeType) {
    const drive = google.drive({ version: 'v3', auth: oAuth2Client });

    const fileMetadata = {
      name: fileName,
    };

    const media = {
      mimeType,
      body: fs.createReadStream(filePath),
    };

    const file = await drive.files.create({
      requestBody: fileMetadata,
      media: media,
      fields: 'id',
    });

    const fileId = file.data.id;

    // Make file public
    await drive.permissions.create({
      fileId,
      requestBody: {
        role: 'reader',
        type: 'anyone',
      },
    });

    const result = await drive.files.get({
      fileId,
      fields: 'webViewLink, webContentLink',
    });

    return result.data;
  }
  */

  async uploadToDrive(filePath, fileName, mimeType) {
    // Validate inputs
    if (!filePath || !fileName || !mimeType) {
      throw new Error(
        `Missing required parameters: ${[
          !filePath && 'filePath',
          !fileName && 'fileName',
          !mimeType && 'mimeType',
        ]
          .filter(Boolean)
          .join(', ')}`
      );
    }

    // Check file exists and is readable
    try {
      await fs.promises.access(filePath, fs.constants.R_OK);
    } catch {
      throw new Error(`File not accessible at path: ${filePath}`);
    }

    // Check file is not empty
    const stats = await fs.promises.stat(filePath);
    if (stats.size === 0) {
      throw new Error(`File is empty (0 bytes): ${filePath}`);
    }

    // Validate OAuth client
    if (!oAuth2Client) {
      throw new Error('Google OAuth2 client is not initialized');
    }

    const credentials = oAuth2Client.credentials;
    if (
      !credentials ||
      (!credentials.access_token && !credentials.refresh_token)
    ) {
      throw new Error(
        'OAuth2 client has no credentials — check your environment variables or token setup'
      );
    }

    // Refresh token if expired
    if (credentials.expiry_date && credentials.expiry_date <= Date.now()) {
      try {
        await oAuth2Client.refreshAccessToken();
      } catch (refreshError) {
        throw new Error(
          `Failed to refresh expired OAuth token: ${refreshError.message}`
        );
      }
    }

    const drive = google.drive({ version: 'v3', auth: oAuth2Client });
    let fileId = null;
    let readStream = null;

    try {
      readStream = fs.createReadStream(filePath);
      readStream.on('error', (streamErr) => {
        throw new Error(`Failed to read file stream: ${streamErr.message}`);
      });

      // Upload file
      let file;
      try {
        file = await drive.files.create({
          requestBody: { name: fileName },
          media: { mimeType, body: readStream },
          fields: 'id',
        });
      } catch (uploadError) {
        const reason =
          uploadError?.response?.data?.error?.message || uploadError.message;
        throw new Error(`Drive file upload failed: ${reason}`);
      }

      fileId = file?.data?.id;
      if (!fileId) {
        throw new Error('Drive did not return a file ID after upload');
      }

      // Set public permissions
      try {
        await drive.permissions.create({
          fileId,
          requestBody: { role: 'reader', type: 'anyone' },
        });
      } catch (permError) {
        await this.deleteDriveFile(drive, fileId);
        throw new Error(
          `Failed to make file public: ${permError?.response?.data?.error?.message || permError.message
          }`
        );
      }

      // Fetch public links
      let result;
      try {
        result = await drive.files.get({
          fileId,
          fields: 'webViewLink, webContentLink',
        });
      } catch (fetchError) {
        throw new Error(`Failed to retrieve file links: ${fetchError.message}`);
      }

      if (!result?.data?.webViewLink) {
        throw new Error(
          `File uploaded (ID: ${fileId}) but no webViewLink returned`
        );
      }

      return result.data;
    } catch (error) {
      if (fileId) {
        await this.deleteDriveFile(drive, fileId).catch((e) =>
          console.error('[uploadToDrive] Cleanup failed:', e.message)
        );
      }
      console.error('[uploadToDrive] Error:', error.message);
      throw error;
    } finally {
      if (readStream && !readStream.destroyed) {
        readStream.destroy();
      }
    }
  }

  async deleteDriveFile(drive, fileId) {
    try {
      await drive.files.delete({ fileId });
    } catch (err) {
      console.error(
        `[uploadToDrive] Could not delete orphaned file ${fileId}:`,
        err.message
      );
    }
  }

  async handleInitiateNINVerify(data) {
    var { NIN, userId } =
      await userUtil.validateHandleInitiateNINVerify.validateAsync(data);

    /*
    const accessToken = await authService.getAuthTokenMonify();
    const body = {
      nin: NIN,
    };*/

    const userResult = await this.UserModel.findByPk(userId);

    if (!userResult) {
      throw new NotFoundError('User not found');
    }

    if (userResult.nin == NIN && userResult.isNinVerified === true) {
      throw new ConflictError('NIN cannot be verified twice');
    }
    try {
      //check if nin is already verified by another user or your self

      userResult.update({ nin: NIN });

      const ninOtp = await this.NinOtpModel.findOne({
        where: { userId: userId, type: 'NIN' },
      });
      if (!ninOtp) {
        await this.NinOtpModel.create({
          userId: userId,
          type: 'NIN',
          verificationCode: 1234,
          expiresIn: new Date(),
          validateFor: 'user',
        });
      } else {
        await this.NinOtpModel.update(
          { verificationCode: 1234, expiresIn: new Date() },
          { where: { userId: userId, type: 'NIN' } }
        );
      }

      /*
      const response = await axios.post(
        `${serverConfig.MONNIFY_BASE_URL}/api/v1/vas/nin-details`,
        body,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        }
      );*/
      // const phone = response.data.responseBody.mobileNumber;
      // authService.sendNINVerificationCode(phone, userId, role)
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error?.response?.data?.error);
    }
  }

  async handleVerifyNIN(data) {
    var { otpCode, userId } =
      await userUtil.validateHandleValidateNIN.validateAsync(data);

    /*
    const accessToken = await authService.getAuthTokenMonify();
    const body = {
      nin: NIN,
    };*/

    const ninOtp = await this.NinOtpModel.findOne({
      where: { userId: userId, type: 'NIN', verificationCode: otpCode },
    });
    if (ninOtp) {
      const user = await this.UserModel.findByPk(userId);
      await user.update({ isNinVerified: true });
    } else {
      throw new ConflictError('Invalid OTP');
    }
    try {
      //check if nin is already verified by another user or your self
      /*
      const response = await axios.post(
        `${serverConfig.MONNIFY_BASE_URL}/api/v1/vas/nin-details`,
        body,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        }
      );*/
      // const phone = response.data.responseBody.mobileNumber;
      // authService.sendNINVerificationCode(phone, userId, role)
    } catch (error) {
      console.log(error?.response?.data);
      throw new SystemError(error.name, error?.response?.data?.error);
    }
  }

  async handleUpdateComplainStatus(data) {
    const { complaintId, status, view } =
      await userUtil.verifyHandleUpdateComplainStatus.validateAsync(data);

    try {
      const complaintResult = await this.ComplaintModel.findByPk(complaintId);
      if (!complaintResult) throw new NotFoundError('Complaint not found');

      const updates = {};
      if (status) updates.status = status;
      if (view) updates.view = view;

      if (Object.keys(updates).length === 0) {
        throw new ValidationError('Nothing to update. Provide status or view.');
      }

      await complaintResult.update(updates);
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error?.parent || error?.message);
    }
  }

  async handleGetComplain() {
    try {
      const complaintResult = await this.ComplaintModel.findAll({
        where: { isDeleted: false },
        include: [
          {
            model: this.UserModel,
            as: 'ComplaintUser',
            attributes: [
              'firstName',
              'lastName',
              'imageUrl',
              'emailAddress',
              'tel',
            ],
          },
        ],
      });
      return complaintResult;
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async fetchNotifications(data) {
    try {
      const { page, limit, user_type, userId } =
        await userUtil.fetchNotifications.validateAsync(data);

      const result = await this.notificationService.fetchNotifications(
        userId,
        { page: parseInt(page), limit: parseInt(limit) },
        user_type
      );

      return result;
    } catch (error) {
      console.log('sssjjsjkkdkdsjjsjsjjsjsj', error);
      throw new SystemError(error?.name, error?.parent || error?.message);
    }
  }

  async countUnreadNotifications(data) {
    await userUtil.countUnreadNotifications.validateAsync(data);

    return await this.notificationService.countUnreadNotifications(data);
  }

  async toggleDelete(notificationId) {
    await this.notificationService.toggleDelete(notificationId);
  }

  async markAsRead(id) {
    try {
      const notification = await this.notificationService.markAsRead(id);

      return notification;
    } catch (error) {
      console.error(error);
      next(error);
    }
  }


  async handleTestInitiateNINVerify(obj) {


    // 13. Load gateway
    await this.loadGateWay('safeHaven.gateway');



    const data = await userUtil.testHandleInitiateNINVerify.validateAsync(
      obj
    );

    //      transferResponse = await this.gateway.initiateTransfer({

    const result = await this.gateway.initiateVerification({
      type: data.type,
      number: data.number,
      debitAccountNumber: data.debitAccountNumber || serverConfig.SAVE_HEAVEN_ACCOUNT_NUMBER,
      async: data.async,
    });

    return result;
  }

  async handleTestVerifyNIN(obj) {

    await this.loadGateWay('safeHaven.gateway');

    const data = await userUtil.testHandleVerifyNIN.validateAsync(obj);

    const result = await this.gateway.validateVerification({
      identityId: data.identityId,
      type: data.type,
      otp: data.otp,
    });

    return result;
  }

  async handleCancelTransaction(data) {
    await userUtil.validateCancelTransaction.validateAsync(data);

    const { transactionId, userId } = data;

    const transaction = await Transaction.findOne({
      where: {
        transactionId,
        userId,
        isDeleted: false,
      },
    });

    if (!transaction) {
      throw new NotFoundError('Transaction not found');
    }

    if (transaction.paymentStatus !== 'pending') {
      throw new BadRequestError(
        `Transaction cannot be cancelled. Current status: ${transaction.paymentStatus}`
      );
    }

    transaction.paymentStatus = 'cancelled';
    transaction.declinedAt = new Date();
    await transaction.save();

    return {
      transactionId: transaction.transactionId,
      paymentStatus: transaction.paymentStatus,
      declinedAt: transaction.declinedAt,
    };
  }

  async handleGenerateAgoraToken(data) {
    const { channelName, uid } =
      await userUtil.verifyGenerateAgoraToken.validateAsync(data);

    try {
      const role = RtcRole.PUBLISHER;

      const expiry = Math.floor(Date.now() / 1000) + 3600; // 1 hour

      const token = RtcTokenBuilder.buildTokenWithUid(
        process.env.AGORA_APP_ID,
        process.env.AGORA_APP_CERTIFICATE,
        channelName,
        uid || 0,
        role,
        expiry
      );

      return {
        token,
        appId: process.env.AGORA_APP_ID,
        channelName,
        uid: uid || 0,
        expiresIn: 3600,
      };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.message);
    }
  }

  async getNotificationsByType(req, res, next) {
    try {
      const { page = 1, limit = 10, type } = req.query;

      const result = await this.notificationService.fetchNotificationsByType(
        req.user.id,
        type,
        { page: parseInt(page), limit: parseInt(limit) }
      );

      return res.status(200).json({
        status: 200,
        message: 'Notifications by type fetched successfully',
        data: result,
      });
    } catch (error) {
      console.error(error);
      next(error);
    }
  }

  async handleSubmitUserMessage(data) {
    const {
      userId,
      title,
      message,
      complaintType,
      orderId = null, // optional default
    } = await userUtil.verifyHandleSubmitUserMessage.validateAsync(data);

    try {
      await this.ComplaintModel.create({
        userId: userId,
        complaintReason: message,
        title: title,
        complaintType,
        orderId,
      });
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleUpdateToken(data) {
    const { fcmToken, userId } =
      await userUtil.verifyHandleUpdateToken.validateAsync(data);

    let userResult = await this.UserModel.findByPk(userId);
    if (!userResult) throw new NotFoundError('User not found.');

    try {
      userResult.update({ fcmToken });
    } catch (error) {
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleSetPin(data) {
    const { passCode, userId } =
      await userUtil.verifyHandleSetPin.validateAsync(data);

    let userResult = await this.UserModel.findOne({
      where: {
        id: userId,
        isEmailValid: true,
        isDeleted: false,
      },
    });

    let myPassCode = passCode + '';

    let hashedPassCode;

    try {
      hashedPassCode = await bcrypt.hash(
        myPassCode,
        Number(serverConfig.SALT_ROUNDS)
      );
    } catch (error) {
      console.log(error);
      throw new SystemError(error);
    }
    userResult.update({ passCode: hashedPassCode });
  }

  async handleEnterPassCode(data) {
    const { passCode, userId } =
      await userUtil.verifyHandleEnterPassCode.validateAsync(data);

    let userResult = await this.UserModel.findOne({
      where: {
        id: userId,
        isEmailValid: true,
        isDeleted: false,
      },
    });

    if (!userResult) throw new NotFoundError('User not found.');

    let myPassCode = passCode + '';

    if (!userResult.passCode) return null;
    if (!(await bcrypt.compare(myPassCode, userResult.passCode))) return null;

    if (userResult.disableAccount) return 'disabled';

    return userResult;
  }

  async handleGetMyMerchant(data) {
    const { userId, distance, range } =
      await userUtil.verifyHandleGetMyMerchant.validateAsync(data);

    try {
      console.log('➡️ Input Params:', { userId, distance, range });

      const MymatchModel = await this.MymatchModel.findOne({
        where: { userId },
      });

      console.log('MymatchModel', MymatchModel);
      if (!MymatchModel) {
        console.warn('⚠️ No MymatchModel found for userId:', userId);
        return [];
      }

      let matches = MymatchModel.matches;
      console.log('📦 Raw matches data:', matches);

      if (typeof matches === 'string') {
        try {
          matches = JSON.parse(matches);
          console.log('✅ Parsed matches:', matches);
        } catch (err) {
          console.error('❌ Invalid matches JSON:', err);
          return [];
        }
      }

      if (!Array.isArray(matches) || matches.length === 0) {
        console.warn('⚠️ Matches is empty or not an array.');
        return [];
      }

      const filteredMatches = [];

      for (let i = 0; i < matches.length; i++) {
        const match = matches[i];
        console.log(`🔍 Checking match ${i + 1}/${matches.length}:`, match);

        const numberActiveOrder = await this.howmanyActiveOrder(
          match.merchantId
        );
        console.log(
          `🧾 Active Orders for ${match.merchantId}:`,
          numberActiveOrder
        );

        const merchant = await this.UserModel.findOne({
          where: { id: match.merchantId, disableAccount: false },
          include: [
            {
              model: MerchantProfile,
              as: 'MerchantProfile',
              attributes: ['displayName', 'deliveryRange', 'imageUrl'],
              where: { accountStatus: 'active' },
            },
            {
              model: this.MerchantAdsModel,
              as: 'UserMerchantAds',
              attributes: ['minAmount', 'maxAmount', 'pricePerThousand'],
              required: true,
            },
          ],
          attributes: ['imageUrl', 'isOnline', 'id', 'firstName', 'lastName'],
        });

        if (!merchant) {
          console.warn('❌ Merchant not found or disabled:', match.merchantId);
          continue;
        }

        if (!merchant.MerchantProfile) {
          console.warn(
            '❌ MerchantProfile missing or inactive:',
            match.merchantId
          );
          continue;
        }

        if (!merchant.UserMerchantAds) {
          console.warn('❌ UserMerchantAds missing:', match.merchantId);
          continue;
        }

        const OrdersModelResult = await this.OrdersModel.count({
          where: {
            isDeleted: false,
            merchantId: match.merchantId /* userId*/,
            hasIssues: false,
          },
        });

        const isWithinDistance = distance ? match.distance <= distance : true;
        const isWithinRange = range
          ? Array.isArray(merchant.MerchantProfile)
            ? merchant.MerchantProfile.some((p) => p.deliveryRange <= range)
            : merchant.MerchantProfile.deliveryRange <= range
          : true;

        console.log(
          `📏 Distance Check: ${isWithinDistance}, Range Check: ${isWithinRange}`
        );

        const profile = merchant.MerchantProfile;

        console.log(
          'profile.dataValues.displayname:',
          profile?.dataValues?.displayname
        );
        console.log(
          'profile.dataValues.displayName:',
          profile?.dataValues?.displayName
        );
        console.log('profile.displayname:', profile?.displayname);
        console.log('profile.displayName:', profile?.displayName);

        console.log(merchant.MerchantProfile);

        const parsedPricePerThousand = this.safeParse(
          merchant.UserMerchantAds.pricePerThousand
        );

        if (isWithinDistance && isWithinRange) {
          filteredMatches.push({
            id: merchant.id,
            name:
              // merchant.MerchantProfile.dataValues.displayname ||
              merchant.MerchantProfile.dataValues.displayName,
            avatar: merchant.MerchantProfile.imageUrl,
            online: merchant.isOnline,
            badge: 'Verified',
            priceRanges: {
              ...merchant.UserMerchantAds.dataValues,
              pricePerThousand: parsedPricePerThousand,
            },
            accuracy: 10,
            distance: match.distance * 1000,
            numberOfOrder: OrdersModelResult,
          });
          console.log(`✅ Match added:`, merchant.id);
        } else {
          console.log('❌ Match failed distance or range check:', {
            merchantId: merchant.id,
            matchDistance: match.distance,
            merchantRange: merchant.MerchantProfile.deliveryRange,
          });
        }
      }

      console.log(`🎯 Total filtered matches: ${filteredMatches.length}`);
      return filteredMatches;
    } catch (error) {
      console.error('🚨 handleGetMyMerchant error:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetMerchantProfile(data) {
    const { userId } =
      await userUtil.verifyHandleGetMerchantProfile.validateAsync(data);

    return await this.MerchantProfileModel.findOne({
      userId,
    });
  }

  async handleSignupMerchant(data) {
    const { displayname, userId, nin, ninName } =
      await userUtil.verifyHandleSignupMerchant.validateAsync(data);

    try {
      const UserModelResult = await this.UserModel.findOne({
        id: userId,
      });
      await UserModelResult.update({ nin, ninName, accountStatus: true });

      await this.MerchantProfileModel.create({
        displayname: displayname,
        accountTier: 1,
        userId: userId,
        accountStatus: 'active',
      });
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }
  /*
  async handleOrderAcceptOrCancel(data) {
    const { orderId, userId, type, reason } =
      await userUtil.verifyHandleOrderAcceptOrCancel.validateAsync(data);
    //try {

    const OrdersModelResult = await this.OrdersModel.findByPk(orderId);
    if (!OrdersModelResult) throw new NotFoundError('Withdrawal request not found');
    if (type === 'cancel') {
      if (OrdersModelResult.orderStatus !== 'completed') {
        try {
          await this.refundOrderTransaction(
            OrdersModelResult,
            'cancelled',
            reason
          );
        } catch (error) {
          new SystemError(error);
        }
      } else {
        throw new ConflictError(
          `Withdrawal request already ${OrdersModelResult.orderStatus}`
        );
      }
    } else if (type === 'reject') {
      if (
        OrdersModelResult.orderStatus !== 'completed' &&
        OrdersModelResult.orderStatus !== 'rejected'
      ) {
        /*
        OrdersModelResult.update({ orderStatus: 'rejected', reason })
          .then(async () => {
            OrdersModelResult.update({ moneyStatus: 'refund' });
            const settingResult = await this.SettingModel.findByPk(1);
            const merchantAdsModelResult = await this.MerchantAdsModel.findOne({
              where: { userId: OrdersModelResult.merchantId },
            });
            const priceData = this.convertToJson(
              merchantAdsModelResult.pricePerThousand
            );
            const serviceCharge = this.convertToJson(
              settingResult.serviceCharge
            );
            const gatewayService = this.convertToJson(
              settingResult.gatewayService
            );

            const amountSummary = await this.getdeliveryAmountSummary(
              priceData,
              OrdersModelResult.amountOrder,
              serviceCharge,
              gatewayService
            );

            const amount =
              amountSummary.amountOrder +
              amountSummary.merchantCharge +
              amountSummary.serviceCharge;
            await this.updateClientWallet(OrdersModelResult.clientId, amount);
            try {
              await this.sendToDevice(
                userResult.fcmToken, // Assuming `userResult` is the customer
                {
                  title: 'Withdrawal Request Rejected ❌',
                  body: `Your withdrawal request was rejected. Please try another merchant. The amount has been refunded to your wallet.`,
                },
                {
                  type: 'ORDER_REJECTED',
                  orderId: rejectedOrder.orderId, // Replace with your actual order object
                }
              );
            } catch (error) {
              console.error('Error updating client wallet:', error);
            }
          })
          .catch((error) => {
            console.error('Update failed:', error);
          });
          
        try {
          await this.refundOrderTransaction(
            OrdersModelResult,
            'rejected',
            reason
          );
        } catch (error) {
          new SystemError(error);
        }
      } else {
        throw new ConflictError(
          `Withdrawal request already ${OrdersModelResult.orderStatus}`
        );
      }
    } else if (type === 'accept') {
      if (OrdersModelResult.orderStatus === 'pending') {
        OrdersModelResult.update({
          orderStatus: 'inProgress',
          startTime: new Date(),
        });
        OrdersModelResult.update({ moneyStatus: 'received' });
      } else {
        throw new ConflictError(
          `Withdrawal request already ${OrdersModelResult.orderStatus}`
        );
      }
    }
    } catch (error) {
      throw new SystemError(error.name, error.parent);
    }
  }
  */

  async handleOrderAcceptOrCancel(data) {
    const { orderId, userId, type, reason } =
      await userUtil.verifyHandleOrderAcceptOrCancel.validateAsync(data);

    const OrdersModelResult = await this.OrdersModel.findByPk(orderId);
    if (!OrdersModelResult)
      throw new NotFoundError('Withdrawal request not found');

    let userResult;
    if (OrdersModelResult.clientId === userId) {
      userResult = await this.UserModel.findByPk(OrdersModelResult.merchantId); // Needed for FCM token
    } else {
      userResult = await this.UserModel.findByPk(OrdersModelResult.clientId);
    }

    // console.log('➡️ Order Action:', { orderId, userId, type, reason });
    if (type === 'cancel') {
      if (
        OrdersModelResult.orderStatus === 'inProgress' ||
        OrdersModelResult.orderStatus === 'pending'
      ) {
        try {
          await this.refundOrderTransaction(
            OrdersModelResult,
            'cancelled',
            reason
          );

          // 🔔 Send cancel notification
          try {
            await this.sendToDevice(
              userResult.fcmToken,
              {
                title: 'Withdrawal Request Cancelled ❌',
                body: 'Your withdrawal request was cancelled and your money refunded to your wallet.',
              },
              {
                type: event.ORDER_CANCELLED,
                orderId: OrdersModelResult.id,
                userId: userResult.id,
                sendto: user_type.CLIENT,
              }
            );
          } catch (error) {
            console.error('Notification failed (cancel):', error);
          }
        } catch (error) {
          throw new SystemError(error);
        }
      } else {
        throw new ConflictError(
          `Withdrawal request already ${OrdersModelResult.orderStatus}`
        );
      }
    } else if (type === 'reject') {
      if (
        OrdersModelResult.orderStatus !== 'completed' &&
        OrdersModelResult.orderStatus !== 'rejected' &&
        OrdersModelResult.orderStatus !== 'cancelled'
      ) {
        try {
          await this.refundOrderTransaction(
            OrdersModelResult,
            'rejected',
            reason
          );

          // 🔔 Send rejection notification
          try {
            await this.sendToDevice(
              userResult.fcmToken,
              {
                title: 'Withdrawal Request Rejected ❌',
                body: `Your withdrawal request was rejected. Please try another merchant. The amount has been refunded to your wallet.`,
              },
              {
                type: event.ORDER_REJECTED,
                orderId: OrdersModelResult.id,
                userId: userResult.id,
                sendto: user_type.CLIENT,
              }
            );
          } catch (error) {
            console.error('Notification failed (reject):', error);
          }
        } catch (error) {
          throw new SystemError(error);
        }
      } else {
        throw new ConflictError(
          `Withdrawal request already ${OrdersModelResult.orderStatus}`
        );
      }
    } else if (type === 'accept') {
      if (OrdersModelResult.orderStatus === 'pending') {
        await OrdersModelResult.update({
          orderStatus: 'inProgress',
          startTime: new Date(),
        });
        await OrdersModelResult.update({ moneyStatus: 'received' });

        // 🔔 Send accept notification
        try {
          await this.sendToDevice(
            userResult.fcmToken,
            {
              title: 'Withdrawal Request Accepted ✅',
              body: 'Your withdrawal request has been accepted and is now in progress.',
            },
            {
              type: event.ORDER_ACCEPTED,

              orderId: OrdersModelResult.id,
              userId: userResult.id,
              sendto: user_type.CLIENT,
            }
          );
        } catch (error) {
          console.error('Notification failed (accept):', error);
        }
      } else {
        throw new ConflictError(
          `Withdrawal request already ${OrdersModelResult.orderStatus}`
        );
      }
    }
  }
  async handleGetSettings() {
    try {
      const settings = await this.SettingModel.findByPk(1);

      if (!settings) return null;

      const data = settings.toJSON();

      const jsonFields = [
        'tiers',
        'defaultAds',
        'gatewayService',
        'serviceCharge',
        'gatewayList',
        'breakPoint',
      ];

      for (const field of jsonFields) {
        try {
          data[field] =
            typeof data[field] === 'string'
              ? JSON.parse(data[field])
              : data[field] ?? [];
        } catch {
          data[field] = [];
        }
      }

      return data;
    } catch (error) {
      console.error('Error fetching settings:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetMyOrderDetails(data) {
    const { orderId, userType, userId } =
      await userUtil.verifyHandleGetMyOrderDetails.validateAsync(data);

    const orderResult = await this.OrdersModel.findByPk(orderId);

    if (!orderResult) throw new NotFoundError('Withdrawal request not found');

    try {
      const merchantAdsModelResult = await this.MerchantAdsModel.findOne({
        where: { UserId: orderResult.merchantId },
      });
      const userResult = await this.UserModel.findByPk(orderResult.clientId);
      const merchantResult = await this.UserModel.findOne({
        where: { id: orderResult.merchantId },
        include: [
          {
            model: MerchantProfile,
            as: 'MerchantProfile',
            attributes: ['displayname', 'tel', 'imageUrl'],
          },
        ],
      });
      const settingResult = await this.SettingModel.findByPk(1);

      if (merchantAdsModelResult?.pricePerThousand && settingResult) {
        const priceData = this.convertToJson(
          merchantAdsModelResult.pricePerThousand
        );
        const serviceCharge = this.convertToJson(settingResult.serviceCharge);
        const gatewayService = this.convertToJson(settingResult.gatewayService);

        this.getdeliveryAmountSummary(
          priceData,
          orderResult.amountOrder,
          serviceCharge,
          gatewayService
        );
      }
      if (userType === 'client') {
        let estimatedDeliveryTime;
        let distance;
        if (orderResult.orderStatus === 'inProgress') {
          distance = this.calculateDistance(
            userResult.lat,
            userResult.lng,
            merchantResult.lat,
            merchantResult.lng
          );

          estimatedDeliveryTime = this.getEstimatedDeliveryTimeByFoot(
            distance / 1000
          );
        }

        const merchantDisplayName =
          merchantResult?.MerchantProfile?.dataValues?.displayname ||
          merchantResult?.MerchantProfile?.displayname ||
          `${merchantResult?.firstName || ''} ${merchantResult?.lastName || ''}`.trim();

        return {
          orderDetails: {
            qrCodeHash: orderResult.qrCodeHash,
            id: orderResult.id,
            orderId: orderResult.orderId,
            orderType: orderResult.orderType,
            distance: distance || orderResult.distance,
            amount: orderResult.amount,
            amountOrder: orderResult.amountOrder,
            orderStatus: orderResult.orderStatus,
            estimatedDeliveryTime,
            isOnline: userResult?.isOnline ?? false,
            startTime: orderResult.startTime,
            endTime: orderResult.endTime,
            clientId: orderResult.clientId,
            merchantId: orderResult.merchantId,
            userDetails: {
              displayname: merchantDisplayName,
              tel: merchantResult?.tel || null,
              image: merchantResult?.MerchantProfile?.imageUrl || null,
              merchantAds: merchantAdsModelResult || null,
              sourceCoordinate: {
                lat: userResult?.lat || null,
                lng: userResult?.lng || null,
              },
              destinationCoordinate: {
                lat: merchantResult?.lat || null,
                lng: merchantResult?.lng || null,
              },
            },
          },
        };
      } else if (userType === 'merchant') {
        let estimatedDeliveryTime;
        let distance;
        if (orderResult.orderStatus === 'inProgress') {
          distance = this.calculateDistance(
            userResult.lat,
            userResult.lng,
            merchantResult.lat,
            merchantResult.lng
          );

          estimatedDeliveryTime = this.getEstimatedDeliveryTimeByFoot(
            distance / 1000
          );
        }
        return {
          orderDetails: {
            id: orderResult.id,
            orderId: orderResult.orderId,
            distance: distance || orderResult.distance,
            amount: orderResult.amount,
            amountOrder: orderResult.amountOrder,
            orderStatus: orderResult.orderStatus,
            estimatedDeliveryTime,
            isOnline: userResult.isOnline,
            startTime: orderResult.startTime,
            endTime: orderResult.endTime,
            clientId: orderResult.clientId,
            merchantId: orderResult.merchantId,
            userDetails: {
              displayname: userResult.firstName + ' ' + userResult.lastName,
              tel: userResult.tel,
              image: userResult.imageUrl,
              destinationCoordinate: {
                lat: userResult.lat,
                lng: userResult.lng,
              },
              sourceCoordinate: {
                lat: merchantResult.lat,
                lng: merchantResult.lng,
              },
            },
          },
        };
      }
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleHasMerchantAds(data) {
    const { userId } = await userUtil.verifyHandleHasMerchantAds.validateAsync(
      data
    );

    console.log('userId', userId);
    console.log('userId', userId);
    console.log('userId', userId);
    console.log('userId', userId);
    console.log('userId', userId);
    console.log('userId', userId);
    console.log('userId', userId);

    const ads = await this.MerchantAdsModel.findOne({
      where: { userId },
    });
    console.log('ads', ads);

    return !!ads; // returns true if exists, false if not
  }

  async handleGetPendingOrders(data) {
    const { userId } =
      await userUtil.verifyHandleGetPendingOrders.validateAsync(data);

    try {
      const orders = await this.OrdersModel.findAll({
        where: {
          merchantId: userId,
          orderStatus: 'pending',
          isDeleted: false,
        },
        order: [['createdAt', 'DESC']],
        include: [
          {
            model: this.UserModel,
            as: 'OrderClient',
            attributes: [
              'id',
              'firstName',
              'lastName',
              'imageUrl',
              'tel',
              'lat',
              'lng',
            ],
          },
        ],
      });

      const formatted = orders.map((order) => ({
        id: order.id,
        orderId: order.orderId,
        amountOrder: order.amountOrder,
        totalAmount: order.totalAmount,
        distance: order.distance,
        note: order.note,
        createdAt: order.createdAt,
        client: order.OrderClient
          ? {
            id: order.OrderClient.id,
            name: `${order.OrderClient.firstName} ${order.OrderClient.lastName}`,
            image: order.OrderClient.imageUrl || null,
            tel: order.OrderClient.tel || null,
            coordinates: {
              lat: order.OrderClient.lat,
              lng: order.OrderClient.lng,
            },
          }
          : null,
      }));

      return {
        total: orders.length,
        orders: formatted,
      };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetOrderStatistic(data) {
    const { userId } =
      await userUtil.verifyHandleGetOrderStatistic.validateAsync(data);
    try {
      const UserModelResult = await this.UserModel.findByPk(userId);
      const CompletedCount = await this.OrdersModel.count({
        where: {
          merchantId: userId,
          orderStatus: 'completed',
          hasIssues: false,
        },
      });
      const CancellCount = await this.OrdersModel.count({
        where: {
          merchantId: userId,
          orderStatus: ['cancelled', 'rejected'],
        },
      });

      const PendingCount = await this.OrdersModel.count({
        where: {
          merchantId: userId,
          orderStatus: 'pending',
        },
      });
      const InProgressCount = await this.OrdersModel.count({
        where: {
          merchantId: userId,
          orderStatus: ['inProgress', 'accepted'],
        },
      });
      const OrdersModelResult = await this.OrdersModel.findAll({
        where: {
          orderStatus: 'inProgress',
          merchantId: userId,
          orderType: 'normal',
        },
      });
      const merchantAdsModelResult = await this.MerchantAdsModel.findOne({
        where: { userId },
      });
      const settingResult = await this.SettingModel.findByPk(1);
      let totalMerchantCharge = 0;

      let priceData;

      if (merchantAdsModelResult) {
        priceData = this.convertToJson(merchantAdsModelResult.pricePerThousand);
      } else {
        priceData = this.convertToJson(settingResult.pricePerThousand);
      }

      const serviceCharge = this.convertToJson(settingResult.serviceCharge);
      const gatewayService = this.convertToJson(settingResult.gatewayService);

      for (let order of OrdersModelResult) {
        const amountSummary = await this.getdeliveryAmountSummary(
          priceData,
          order.amountOrder,
          serviceCharge,
          gatewayService
        );
        // Coerce to Number — these can come back as strings (e.g. Sequelize
        // DECIMAL fields), which previously caused string concatenation
        // instead of addition (e.g. "1000" + "680" -> "1000680").
        const orderAmount = Number(amountSummary.amountOrder) || 0;
        const merchantCharge = Number(amountSummary.merchantCharge) || 0;
        totalMerchantCharge += orderAmount + merchantCharge;
      }

      // ── Include accepted Special Withdrawal requests in escrow ───────────
      const swAcceptedRequests = await this.OrdersModel.findAll({
        where: {
          merchantId: userId,
          orderStatus: 'inProgress',
          orderType: 'special',
          isDeleted: false,
        },
      });
      for (const swReq of swAcceptedRequests) {
        // Mirror _swSettleFunds payout logic
        /* let swPayout = swReq.amount + swReq.merchantCharge;
        if (swReq.chargeBearer === 'Merchant' || swReq.chargeBearer === 'Both') {
          swPayout = swReq.amount + swReq.merchantCharge - swReq.companyCharge;
        }*/
        totalMerchantCharge += Number(swReq.totalAmount) || 0;
      }

      const balance =
        Number(this.convertToJson(UserModelResult.walletBalance)?.current) || 0;

      return {
        Balance: balance,
        EscrowBalance: totalMerchantCharge,
        CompletedCount,
        PendingCount,
        CancellCount,
        InProgressCount,
      };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }
  async handleWhoIAm(data) {
    const { userId } = await userUtil.verifyHandleWhoIAm.validateAsync(data);

    try {
      let userResult = await this.UserModel.findOne({
        where: {
          id: userId,
          isEmailValid: true,
          isDeleted: false,
        },
        attributes: {
          exclude: [
            'password',
            'refreshToken',
            'nin',
            'telCode',
            'passCode',
            'isDeleted',
            'ipAdress',
            'notificationId',
            'disableAccount',
          ],
        },
        include: [
          {
            model: MerchantProfile,
            as: 'MerchantProfile', // Ensure this matches the alias in associations
            //attributes: ["id", "businessName", "businessType"], // Add required fields
            required: false,
          },
        ],
      });

      if (userResult) {
        const promoSummary = await this.getUserPromoSummary(userId);
        if (promoSummary) {
          userResult.setDataValue(
            'allowedToWithdraw',
            promoSummary.allowedToWithdraw
          );
          userResult.setDataValue(
            'withdrawableBalance',
            promoSummary.withdrawableBalance
          );
          userResult.setDataValue(
            'promoBalance',
            promoSummary.activePromoBalance
          );
          userResult.setDataValue(
            'hasActivePromo',
            promoSummary.hasActivePromo
          );
          userResult.setDataValue(
            'specialWithdrawalOnlyBalance',
            promoSummary.activePromoBalance
          );
        }
      }

      return userResult;
    } catch (error) {
      console.error('Error fetching transactions with details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleToggleVerification(data) {
    const { userId, field, value } =
      await userUtil.verifyHandleToggleVerification.validateAsync(data);

    const allowedFields = [
      'isDisplayNameMerchantSet',
      'isFaceVerified',
      'isninImageVerified',
      'isNinVerified',
    ];

    if (!allowedFields.includes(field)) {
      throw new BadRequestError('Invalid field provided');
    }

    console.log('➡️ Toggling Verification:', { userId, field, value });
    const user = await this.UserModel.findByPk(userId);

    if (!user) {
      throw new NotFoundError('User not found');
    }
    try {
      await user.update({
        [field]: value,
      });
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetVerificationSettings() {
    try {
      const setting = await this.SettingModel.findOne({
        where: { isDeleted: false },
        attributes: [
          'ninVerificationEnabled',
          'ninImageUploadEnabled',
          'nameVerificationEnabled',
          'faceVerificationEnabled',
        ],
      });

      if (!setting)
        throw new SystemError('NotFoundError', 'Settings not found');

      return {
        ninVerificationEnabled: setting.ninVerificationEnabled,
        ninImageUploadEnabled: setting.ninImageUploadEnabled,
        nameVerificationEnabled: setting.nameVerificationEnabled,
        faceVerificationEnabled: setting.faceVerificationEnabled,
      };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleUpdateVerificationSettings(data) {
    const validated =
      await userUtil.verifyHandleUpdateVerificationSettings.validateAsync(data);

    try {
      const setting = await this.SettingModel.findOne({
        where: { isDeleted: false },
      });

      if (!setting)
        throw new SystemError('NotFoundError', 'Settings not found');

      await setting.update(validated);

      return {
        ninVerificationEnabled: setting.ninVerificationEnabled,
        ninImageUploadEnabled: setting.ninImageUploadEnabled,
        nameVerificationEnabled: setting.nameVerificationEnabled,
        faceVerificationEnabled: setting.faceVerificationEnabled,
      };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleUpdateSettings(data) {
    const { userId, ...fields } =
      await userUtil.verifyHandleUpdateSettings.validateAsync(data);

    try {
      const setting = await this.SettingModel.findByPk(1);

      if (!setting) {
        throw new NotFoundError('Settings not found');
      }

      // Serialize JSON fields before saving
      const jsonFields = [
        'tiers',
        'defaultAds',
        'gatewayService',
        'serviceCharge',
        'gatewayList',
      ];

      const updatePayload = {};

      for (const [key, value] of Object.entries(fields)) {
        if (jsonFields.includes(key) && Array.isArray(value)) {
          updatePayload[key] = JSON.stringify(value);
        } else {
          updatePayload[key] = value;
        }
      }

      await setting.update(updatePayload);

      return await this.SettingModel.findByPk(1);
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleUpdateAdmin(data) {
    const { userId, ...updateData } =
      await userUtil.verifyHandleUpdateAdmin.validateAsync(data);
    try {
      const adminResult = await this.AdminModel.findByPk(userId);
      if (!adminResult) throw new NotFoundError('Admin not found');
      await adminResult.update(updateData);
      return adminResult;
    } catch (error) {
      console.error('Error updating admin:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetAdmins(data) {
    const { userId } = await userUtil.verifyHandleGetAdmins.validateAsync(data);
    try {
      const admins = await this.AdminModel.findAll({
        where: { isDeleted: false },
        attributes: [
          'id',
          'emailAddress',
          'firstName',
          'role',
          'privilege',
          'createdAt',
          'disableAccount',
        ],
      });
      return admins;
    } catch (error) {
      console.error('Error fetching transactions with details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetTransaction(data) {
    try {
      return await this.TransactionModel.findAll();
    } catch (error) {


      console.error('Error fetching transactions  details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleCreateAdmin(data) {
    const { emailAddress, password, privilege, firstName, lastName } =
      await userUtil.verifyHandleCreateAdmin.validateAsync(data);
    try {
      const hashedPassword = await bcrypt.hash(
        password,
        Number(serverConfig.SALT_ROUNDS)
      );
      const adminResult = await this.AdminModel.create({
        emailAddress,
        password: hashedPassword,
        firstName,
        lastName,
        privilege,
        image:
          'https://res.cloudinary.com/dvznn9s4g/image/upload/v1744630235/avatar_inchq3.jpg',
      });

      await this.sendEmailCredential(emailAddress, password, firstName);
      return adminResult;
    } catch (error) {
      console.error('Error creating admin:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async getLocationName(lat, lng) {
    if (!lat || !lng) return null;

    // 1. Primary: Nominatim
    try {
      await this.#waitGeoRateLimit();

      const geoUrl =
        serverConfig.REVERSE_GEOCODING ||
        'https://nominatim.openstreetmap.org/reverse';
      const response = await axios.get(geoUrl, {
        params: { lat, lon: lng, format: 'json', addressdetails: 1 },
        headers: {
          'User-Agent': 'billbolt/1.0 (https://fidopoint-app.netlify.app)',
        },
        timeout: 6000,
      });

      this.#lastGeoRequestTime = Date.now();

      const addr = response.data?.address;
      if (addr) {
        const lga =
          addr.county ||
          addr.city_district ||
          addr.municipality ||
          addr.local_government;
        const state = addr.state || addr.state_district || addr.region;
        const place = addr.city || addr.town || addr.suburb || addr.village;
        const resolved = lga || state || place || null;
        if (resolved) return resolved;
      }
    } catch (err) {
      console.warn(
        '[getLocationName] Nominatim failed:',
        err?.response?.status || err?.message
      );
    }

    // 2. Fallback: Photon (does not block shared cloud IPs like Render)
    try {
      const photonRes = await axios.get('https://photon.komoot.io/reverse', {
        params: { lat, lon: lng },
        timeout: 6000,
      });
      const props = photonRes.data?.features?.[0]?.properties;
      if (props) {
        return (
          props.county ||
          props.district ||
          props.state ||
          props.city ||
          props.locality ||
          null
        );
      }
    } catch (err) {
      console.warn(
        '[getLocationName] Photon fallback failed:',
        err?.response?.status || err?.message
      );
    }

    return null;
  }

  async handleGetUsers(data) {
    const {
      type,
      page,
      limit,
      search,
      accountStatus,
      isOnline,
      merchantActivated,
      isEmailValid,
      country,
      isEmailVerified,
    } = await userUtil.verifyHandleGetUsers.validateAsync(data);

    try {
      const offset = (page - 1) * limit;

      let whereCondition = {};

      if (search) {
        whereCondition[Op.or] = [
          { firstName: { [Op.like]: `%${search}%` } },
          { lastName: { [Op.like]: `%${search}%` } },
          { emailAddress: { [Op.like]: `%${search}%` } },
          { tel: { [Op.like]: `%${search}%` } },
        ];
      }

      if (accountStatus === 'Disabled') whereCondition.disableAccount = true;
      if (accountStatus === 'Active') whereCondition.disableAccount = false;
      if (isOnline != null) whereCondition.isOnline = isOnline;
      if (merchantActivated != null)
        whereCondition.merchantActivated = merchantActivated;
      if (isEmailValid != null) whereCondition.isEmailValid = isEmailValid;
      if (country) whereCondition.country = { [Op.like]: `%${country}%` };

      const emailValidationFilter =
        isEmailValid !== undefined ? isEmailValid : isEmailVerified;
      if (emailValidationFilter !== undefined && emailValidationFilter !== null) {
        whereCondition.isEmailValid = emailValidationFilter;
      }

      const includeConditions = [
        { model: Orders, as: 'ClientOrder', required: false },
        { model: Orders, as: 'MerchantOrder', required: false },
        {
          model: MerchantProfile,
          as: 'MerchantProfile',
          required: type === 'merchant',
        },
      ];

      const totalUsers = await this.UserModel.count({
        where: whereCondition,
        include:
          type === 'merchant'
            ? [
              {
                model: MerchantProfile,
                as: 'MerchantProfile',
                required: true,
              },
            ]
            : [],
        distinct: true,
      });

      const activeUsers = await this.UserModel.count({
        where: { ...whereCondition, isOnline: true },
        include: [
          {
            model: MerchantProfile,
            as: 'MerchantProfile',
            required: true,
            where: {
              accountStatus: 'active',
              isDeleted: false,
              disableAccount: false,
            },
          },
        ],
        distinct: true,
      });

      const newUsersThisMonth = await this.UserModel.count({
        where: {
          ...whereCondition,
          createdAt: { [Op.gte]: new Date(new Date().setDate(1)) },
        },
        include:
          type === 'merchant'
            ? [
              {
                model: MerchantProfile,
                as: 'MerchantProfile',
                required: true,
              },
            ]
            : [],
        distinct: true,
      });

      /* ---------------- PAGINATED FETCH ---------------- */

      const users = await this.UserModel.findAll({
        where: whereCondition,
        limit,
        offset,
        order: [['createdAt', 'DESC']],
        attributes: [
          'id',
          'imageUrl',
          'emailAddress',
          'isEmailValid',
          'firstName',
          'lastName',
          'walletBalance',
          'createdAt',
          'disableAccount',
          'merchantActivated',
          'tel',
          'isOnline',
          'lat',
          'lng',
          'state',
          'updatedAt',
        ],
        include: includeConditions,
        distinct: true,
      });

      /* ---------------- BUILD RESPONSE (fast direct load from db) ---------------- */

      const userData = [];

      for (const user of users) {
        const parsedWallet = this.safeParse(user.walletBalance);

        userData.push({
          id: user.id,
          avatar:
            type === 'merchant' && user.MerchantProfile
              ? user.MerchantProfile.imageUrl
              : user.imageUrl,
          email: user.emailAddress,
          isEmailValid: user.isEmailValid,
          isEmailVerified: user.isEmailValid,
          name:
            type === 'merchant' && user.MerchantProfile
              ? `${user.firstName} ${user.lastName} (${user.MerchantProfile.displayName})`
              : `${user.firstName} ${user.lastName}`,
          walletBalance: parsedWallet.current,
          orders:
            (user.ClientOrder?.length || 0) + (user.MerchantOrder?.length || 0),
          dateJoined: user.createdAt,
          accountStatus: user.disableAccount ? 'Disabled' : 'Active',
          merchantStatus: !!user.MerchantProfile,
          merchantAccountStatus: user?.MerchantProfile?.accountStatus || null,
          tel: user.tel,
          isOnline: user.isOnline,
          lat: user.lat,
          lng: user.lng,
          location: user.state,
          state: user.state,
          updatedAt: user.updatedAt,
        });
      }

      /* ---------------- RESPONSE ---------------- */

      return {
        meta: {
          page,
          limit,
          totalUsers,
          totalPages: Math.ceil(totalUsers / limit),
        },
        stats: {
          totalUsers,
          activeUsers,
          newUsersThisMonth,
        },
        users: userData,
      };
    } catch (error) {
      console.error('Error fetching user data:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetUsersData(data) {
    const { userId } = await userUtil.verifyHandleGetUsersData.validateAsync(
      data
    );
    try {
      const user = await this.UserModel.findOne({
        where: { id: userId },
        attributes: [
          'id',
          'imageUrl',
          'emailAddress',
          'firstName',
          'lastName',
          'walletBalance',
          'createdAt',
          'disableAccount',
          'merchantActivated',
          'tel',
          'bankName',
          'bankCode',
          'settlementAccount',
          'state',
        ],
        include: [
          {
            model: Orders,
            as: 'MerchantOrder',
            attributes: [
              'id',
              'orderStatus',
              'moneyStatus',
              'transactionTime',
              'sessionId',
              'distance',
              'amountOrder',
              'totalAmount',
              'rating',
              'qrCodeHash',
              'hasIssues',
              'note',
              'transactionId',
              'createdAt',
              'merchantId',
            ],
            required: false,
          },
          {
            model: MerchantProfile,
            as: 'MerchantProfile',
            attributes: [
              'id',
              'displayName',
              'tel',
              'imageUrl',
              'accountTier',
              'accountStatus',
              'deliveryRange',
              'walletBalance',
              'disableAccount',
            ],
            required: false,
          },
        ],
      });

      if (!user) {
        throw new SystemError('UserNotFound', 'User does not exist');
      }
      // console.log(user);
      const userData = {
        id: user.id,
        avatar:
          user.merchantActivated && user.MerchantProfile
            ? user.MerchantProfile.imageUrl
            : user.imageUrl,
        email: user.emailAddress,
        name:
          user.merchantActivated && user.MerchantProfile
            ? `${user.firstName} ${user.lastName} (${user.MerchantProfile.displayName})`
            : `${user.firstName} ${user.lastName}`,
        walletBalance: user.walletBalance?.current || 0,
        orders:
          (user.ClientOrder?.length || 0) + (user.MerchantOrder?.length || 0),
        dateJoined: user.createdAt,
        accountStatus: user.disableAccount ? 'Disabled' : 'Active',
        merchantStatus: user.merchantActivated,
        tel: user.tel,
        bankDetails: user.bankName
          ? {
            bankName: user.bankName,
            bankCode: user.bankCode,
            settlementAccount: user.settlementAccount,
          }
          : null,
        merchantProfile: user.MerchantProfile
          ? {
            id: user.MerchantProfile.id,
            displayName: user.MerchantProfile.displayName,
            tel: user.MerchantProfile.tel,
            imageUrl: user.MerchantProfile.imageUrl,
            accountTier: user.MerchantProfile.accountTier,
            accountStatus: user.MerchantProfile.accountStatus,
            deliveryRange: user.MerchantProfile.deliveryRange,
            walletBalance: user.MerchantProfile.walletBalance,
            disableAccount: user.MerchantProfile.disableAccount,
          }
          : null,
        state: user.state,
      };

      const orders = [
        ...user.MerchantOrder.map((order) => ({
          orderId: order.id,
          clientId: user.id,
          merchantId: order.merchantId,
          status: order.orderStatus,
          moneyStatus: order.moneyStatus,
          transactionTime: order.transactionTime,
          sessionId: order.sessionId,
          distance: order.distance,
          amountOrder: order.amountOrder,
          totalAmount: order.totalAmount,
          rating: order.rating,
          qrCodeHash: order.qrCodeHash,
          hasIssues: order.hasIssues,
          note: order.note,
          transactionId: order.transactionId,
          createdAt: order.createdAt,
        })),
      ];

      return { user: userData, orders };
    } catch (error) {
      console.error('Error fetching user data:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetUserProfile(data) {
    const { userId } = await userUtil.verifyHandleGetUserProfile.validateAsync(
      data
    );

    try {
      const user = await this.UserModel.findOne({
        where: { id: userId, isDeleted: false },
        attributes: {
          exclude: ['password', 'refreshToken', 'passCode', 'fcmToken'],
        },
        include: [
          {
            model: MerchantProfile,
            as: 'MerchantProfile',
            required: false,
            attributes: [
              'displayName',
              'imageUrl',
              'accountTier',
              'accountStatus',
              'deliveryRange',
            ],
          },
        ],
      });

      if (!user) throw new NotFoundError('User not found');

      const promoSummary = await this.getUserPromoSummary(userId);
      if (promoSummary) {
        user.setDataValue(
          'allowedToWithdraw',
          promoSummary.allowedToWithdraw
        );
        user.setDataValue(
          'withdrawableBalance',
          promoSummary.withdrawableBalance
        );
        user.setDataValue(
          'promoBalance',
          promoSummary.activePromoBalance
        );
        user.setDataValue(
          'hasActivePromo',
          promoSummary.hasActivePromo
        );
        user.setDataValue(
          'specialWithdrawalOnlyBalance',
          promoSummary.activePromoBalance
        );
      }

      return user;
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleToggleUserAccount(data) {
    const { targetUserId, action } =
      await userUtil.verifyHandleToggleUserAccount.validateAsync(data);

    try {
      const user = await this.UserModel.findOne({
        where: { id: targetUserId, isDeleted: false },
      });

      if (!user) throw new NotFoundError('User not found');

      const isSuspending = action === 'suspend';

      await user.update({ disableAccount: isSuspending });

      // Send email notification
      try {
        await mailService.sendMail({
          to: user.emailAddress,
          subject: isSuspending
            ? 'Your account has been suspended'
            : 'Your account has been activated',
          templateName: isSuspending ? 'accountSuspended' : 'accountActivated',
          variables: {
            firstName: user.firstName,
          },
        });
      } catch (mailError) {
        console.error('Email notification failed:', mailError);
        // non-blocking — don't throw
      }

      // Send push notification
      if (user.fcmToken) {
        try {
          await this.sendToDevice(
            user.fcmToken,
            {
              title: isSuspending
                ? 'Account Suspended ❌'
                : 'Account Activated ✅',
              body: isSuspending
                ? 'Your account has been suspended. Contact support for help.'
                : 'Your account has been reactivated. Welcome back!',
            },
            {
              type: isSuspending ? 'ACCOUNT_SUSPENDED' : 'ACCOUNT_ACTIVATED',
              userId: user.id,
            }
          );
        } catch (pushError) {
          console.error('Push notification failed:', pushError);
        }
      }

      return {
        userId: user.id,
        disableAccount: isSuspending,
        status: isSuspending ? 'suspended' : 'activated',
      };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleToggleWithdrawal(data) {
    const { targetUserId, allow } =
      await userUtil.verifyHandleToggleWithdrawal.validateAsync(data);

    try {
      const user = await this.UserModel.findOne({
        where: { id: targetUserId, isDeleted: false },
      });

      if (!user) throw new NotFoundError('User not found');

      await user.update({ canWithdraw: allow });

      // Send email
      try {
        await mailService.sendMail({
          to: user.emailAddress,
          subject: allow
            ? 'Withdrawal enabled on your account'
            : 'Withdrawal disabled on your account',
          templateName: allow ? 'withdrawalEnabled' : 'withdrawalDisabled',
          variables: {
            firstName: user.firstName,
          },
        });
      } catch (mailError) {
        console.error('Email notification failed:', mailError);
      }

      // Send push
      if (user.fcmToken) {
        try {
          await this.sendToDevice(
            user.fcmToken,
            {
              title: allow ? 'Withdrawal Enabled ✅' : 'Withdrawal Disabled ❌',
              body: allow
                ? 'You can now withdraw funds from your wallet.'
                : 'Withdrawals have been disabled on your account.',
            },
            {
              type: allow ? 'WITHDRAWAL_ENABLED' : 'WITHDRAWAL_DISABLED',
              userId: user.id,
            }
          );
        } catch (pushError) {
          console.error('Push notification failed:', pushError);
        }
      }

      return {
        userId: user.id,
        canWithdraw: allow,
      };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleSubmitNoMerchantFound(data) {
    const { userId, message, orderId } =
      await userUtil.verifyHandleSubmitNoMerchantFound.validateAsync(data);

    try {
      const user = await this.UserModel.findOne({
        where: { id: userId, isDeleted: false },
      });

      if (!user) throw new NotFoundError('User not found');

      const complaint = await this.ComplaintModel.create({
        userId,
        orderId: orderId || null,
        complaintType: 'service',
        title: 'No Merchant Found',
        complaintReason: message,
        status: 'open',
        view: 'unseen',
      });

      return { complaintId: complaint.id };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetComplaints(data) {
    const { page, limit, search, status, view, complaintType } =
      await userUtil.verifyHandleGetComplaints.validateAsync(data);

    try {
      const offset = (page - 1) * limit;

      const whereCondition = { isDeleted: false };

      if (status) whereCondition.status = status;
      if (view) whereCondition.view = view;
      if (complaintType) whereCondition.complaintType = complaintType;

      // search by title or reason
      if (search) {
        whereCondition[Op.or] = [
          { title: { [Op.like]: `%${search}%` } },
          { complaintReason: { [Op.like]: `%${search}%` } },
        ];
      }

      const { count, rows: complaints } =
        await this.ComplaintModel.findAndCountAll({
          where: whereCondition,
          limit,
          offset,
          order: [['createdAt', 'DESC']],
          include: [
            {
              model: this.UserModel,
              as: 'ComplaintUser',
              attributes: [
                'id',
                'firstName',
                'lastName',
                'emailAddress',
                'imageUrl',
                'tel',
              ],
            },
          ],
        });

      const formatted = complaints.map((c) => ({
        id: c.id,
        title: c.title,
        complaintType: c.complaintType,
        complaintReason: c.complaintReason,
        status: c.status,
        view: c.view,
        orderId: c.orderId || null,
        createdAt: c.createdAt,
        user: c.ComplaintUser
          ? {
            id: c.ComplaintUser.id,
            name: `${c.ComplaintUser.firstName} ${c.ComplaintUser.lastName}`,
            email: c.ComplaintUser.emailAddress,
            image: c.ComplaintUser.imageUrl,
            tel: c.ComplaintUser.tel,
          }
          : null,
      }));

      return {
        meta: {
          page,
          limit,
          total: count,
          totalPages: Math.ceil(count / limit),
          unseen: await this.ComplaintModel.count({
            where: { isDeleted: false, view: 'unseen' },
          }),
        },
        complaints: formatted,
      };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  maskAccountNumber(accountNumber) {
    if (!accountNumber) return '';

    const visibleDigits = 4; // show last 4 digits
    const maskedLength = accountNumber.length - visibleDigits;

    return '*'.repeat(maskedLength) + accountNumber.slice(-visibleDigits);
  }

  // ─────────────────────────────────────────────────────────────
  // STEP 1: Initiate withdrawal — validate, send OTP, return tokens
  // ─────────────────────────────────────────────────────────────
  async handleInitiateWithdrawal(data) {
    const { userId, amount } =
      await userUtil.verifyHandleInitiateWithdrawal.validateAsync(data);

    // 1. Find user — must be active
    const user = await this.UserModel.findOne({
      where: {
        id: userId,
        isDeleted: false,
        disableAccount: false,
        isEmailValid: true,
      },
    });

    if (!user) throw new NotFoundError('User not found or account is disabled');

    // 2. Check admin has enabled withdrawals for this user
    if (!user.canWithdraw) {
      throw new BadRequestError(
        'Withdrawals are not enabled on your account. Please contact support'
      );
    }

    // 3. Check user has a saved bank account — pick from user record directly
    if (
      !user.settlementAccount ||
      !user.bankCode ||
      !user.accountName ||
      !user.nameEnquiryReference
    ) {
      throw new BadRequestError(
        'Please set up your withdrawal bank account before withdrawing'
      );
    }

    // 4. Check wallet balance & withdrawable allowance
    const promoSummary = await this.getUserPromoSummary(userId);
    const currentBalance = promoSummary ? promoSummary.totalBalance : 0;
    const withdrawableBalance = promoSummary
      ? promoSummary.withdrawableBalance
      : 0;

    if (currentBalance < amount) {
      throw new BadRequestError(
        `Insufficient balance. Available: ₦${currentBalance}, Requested: ₦${amount}`
      );
    }

    if (amount > withdrawableBalance) {
      if (promoSummary && promoSummary.activePromoBalance > 0) {
        throw new BadRequestError(
          `Insufficient withdrawable balance. You can only directly withdraw funds funded by yourself (₦${withdrawableBalance}). Your promotional credit of ₦${promoSummary.activePromoBalance} can only be spent on normal orders or special withdrawal requests.`
        );
      }
      throw new BadRequestError(
        `Insufficient withdrawable balance. Allowed: ₦${withdrawableBalance}, Requested: ₦${amount}`
      );
    }

    try {
      // 5. Generate security tokens
      const otp = Math.floor(Math.random() * 900000) + 100000;
      const csrfToken = crypto.randomBytes(32).toString('hex');
      const withdrawalToken = crypto.randomBytes(32).toString('hex');
      const expiresIn = new Date(Date.now() + 10 * 60 * 1000); // 10 mins

      // 6. Store payload server-side using user's saved bank details
      //    Client cannot influence destination account or amount after this
      const pendingPayload = {
        amount,
        bankCode: user.bankCode,
        accountNumber: user.settlementAccount,
        accountName: user.accountName,
        bankName: user.bankName,
        nameEnquiryReference: user.nameEnquiryReference,
      };

      // 7. Upsert into NinOtp table with type: 'withdrawal'
      const [record] = await this.NinOtpModel.findOrCreate({
        where: {
          userId,
          type: 'withdrawal',
          isDeleted: false,
        },
        defaults: {
          userId,
          type: 'withdrawal',
          validateFor: 'user',
          verificationCode: otp,
          csrfToken,
          withdrawalToken,
          pendingPayload,
          expiresIn,
          isUsed: false,
        },
      });

      // Always refresh — invalidates any previous pending OTP
      await record.update({
        verificationCode: otp,
        csrfToken,
        withdrawalToken,
        pendingPayload,
        expiresIn,
        isUsed: false,
      });

      // 8. Send OTP email
      await mailService.sendMail({
        to: user.emailAddress,
        subject: 'Withdrawal OTP - Action Required',
        templateName: 'withdrawalOtp',
        variables: {
          firstName: this.maskAccountNumber(user.firstName),
          otp,
          amount,
          accountNumber: this.maskAccountNumber(user.settlementAccount),
          accountName: this.maskAccountNumber(user.accountName),
          bankName: user.bankName,
        },
      });

      // 9. Return tokens + masked bank info so client can show confirmation UI
      return {
        csrfToken,
        withdrawalToken,
        message: 'OTP sent to your registered email address',
        expiresInMinutes: 10,
        // Show user which account will receive the money
        destination: {
          bankName: user.bankName,
          accountName: user.accountName,
          // Mask account number e.g 0117****837
          accountNumber: user.settlementAccount.replace(
            /^(.{4})(.*)(.{3})$/,
            (_, a, b, c) => a + '*'.repeat(b.length) + c
          ),
        },
      };
    } catch (error) {
      console.error('handleInitiateWithdrawal error:', error);
      throw new SystemError(error.name, error.message);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // STEP 2: Verify OTP + execute withdrawal
  // ─────────────────────────────────────────────────────────────
  async handleVerifyWithdrawalOtp(data) {
    const { userId, otp, csrfToken, withdrawalToken } =
      await userUtil.verifyHandleVerifyWithdrawalOtp.validateAsync(data);

    // 1. Find the OTP record
    const record = await this.NinOtpModel.findOne({
      where: {
        userId,
        isUsed: false,
        isDeleted: false,
        type: 'withdrawal',
      },
    });

    if (!record) {
      console.log(
        '[verifyOtp] ❌ Step 1 FAILED: No record found for userId:',
        userId
      );
      throw new NotFoundError(
        'No pending withdrawal found. Please initiate a new withdrawal'
      );
    }

    // 2. Check expiry
    const now = new Date();
    const expiry = new Date(record.expiresIn);

    if (now > expiry) {
      throw new BadRequestError(
        'OTP has expired. Please initiate a new withdrawal'
      );
    }

    if (record.csrfToken !== csrfToken) {
      throw new BadRequestError('Security validation failed. Please try again');
    }

    if (record.withdrawalToken !== withdrawalToken) {
      throw new BadRequestError('Invalid withdrawal session. Please try again');
    }

    // 5. Validate OTP
    const storedOtp = Number(record.verificationCode);
    const receivedOtp = Number(otp);

    if (storedOtp !== receivedOtp) {
      console.log('[verifyOtp] ❌ Step 5 FAILED: OTP mismatch');
      throw new BadRequestError('Invalid OTP. Please check your email');
    }

    // 6. Mark as used
    await record.update({ isUsed: true });
    console.log('[verifyOtp] ✅ Step 6 PASSED: Record marked as used');

    // 7. Re-fetch user
    console.log('[verifyOtp] Step 7: Fetching user userId:', userId);
    const user = await this.UserModel.findOne({
      where: {
        id: userId,
        isDeleted: false,
        disableAccount: false,
        isEmailValid: true,
      },
    });

    if (!user) {
      console.log(
        '[verifyOtp] ❌ Step 7 FAILED: User not found or disabled for userId:',
        userId
      );
      throw new NotFoundError('User not found or account is disabled');
    }

    // 8. Check canWithdraw
    if (!user.canWithdraw) {
      console.log('[verifyOtp] ❌ Step 8 FAILED: canWithdraw is false');
      throw new BadRequestError(
        'Withdrawals have been disabled on your account. Please contact support'
      );
    }
    console.log('[verifyOtp] ✅ Step 8 PASSED: canWithdraw is true');

    // 9. Parse pending payload
    console.log('[verifyOtp] Step 9: Parsing pendingPayload...');
    const pendingPayload =
      typeof record.pendingPayload === 'string'
        ? JSON.parse(record.pendingPayload)
        : record.pendingPayload;

    const {
      amount,
      bankCode,
      accountNumber,
      nameEnquiryReference,
      accountName,
    } = pendingPayload;
    console.log('[verifyOtp] ✅ Step 9 PASSED: Payload parsed:', {
      amount,
      bankCode,
      accountNumber,
      nameEnquiryReference,
      accountName,
    });

    // 10. Check balance & withdrawable allowance
    console.log('[verifyOtp] Step 10: Checking wallet balance...');
    const promoSummary = await this.getUserPromoSummary(userId);
    const currentBalance = promoSummary ? promoSummary.totalBalance : 0;
    const withdrawableBalance = promoSummary
      ? promoSummary.withdrawableBalance
      : 0;

    if (currentBalance < amount) {
      console.log('[verifyOtp] ❌ Step 10 FAILED: Insufficient balance');
      throw new BadRequestError(
        `Insufficient balance. Available: ₦${currentBalance}`
      );
    }

    if (amount > withdrawableBalance) {
      console.log(
        '[verifyOtp] ❌ Step 10 FAILED: Exceeds allowed withdrawable balance'
      );
      throw new BadRequestError(
        `Insufficient withdrawable balance. Allowed: ₦${withdrawableBalance}. Promotional credit can only be spent on normal orders or special withdrawal requests.`
      );
    }
    console.log('[verifyOtp] ✅ Step 10 PASSED: Balance sufficient');

    // 11. Debit wallet
    console.log(
      '[verifyOtp] Step 11: Debiting wallet — userId:',
      userId,
      'amount:',
      amount
    );
    await authService.debitWallet(userId, amount);
    console.log('[verifyOtp] ✅ Step 11 PASSED: Wallet debited');

    // 12. Create transaction record  ← FIX: store the result so we can update it later
    const paymentReference = authService.generateOrderId('NG_TX', 10);

    const transactionResult = await this.TransactionModel.create({
      userId,
      amount,
      transactionId: paymentReference,
      transactionType: 'withdrawal',
      paymentStatus: 'pending',
      transactionFrom: 'wallet',
    });

    // 13. Load gateway
    await this.loadGateWay('safeHaven.gateway');

    // 14. Initiate transfer
    console.log('[verifyOtp] Step 14: Initiating transfer with payload:', {
      nameEnquiryReference,
      debitAccountNumber: serverConfig.SAVE_HEAVEN_ACCOUNT_NUMBER,
      beneficiaryBankCode: bankCode,
      beneficiaryAccountNumber: accountNumber,
      amount,
      paymentReference,
    });

    let transferResponse;

    try {
      transferResponse = await this.gateway.initiateTransfer({
        nameEnquiryReference,
        debitAccountNumber: serverConfig.SAVE_HEAVEN_ACCOUNT_NUMBER,
        beneficiaryBankCode: bankCode,
        beneficiaryAccountNumber: accountNumber,
        amount,
        saveBeneficiary: false,
        narration: `Withdrawal - ${user.firstName} ${user.lastName}`,
        paymentReference,
      });

      console.log(
        '[verifyOtp] Step 14: Raw transfer response:',
        JSON.stringify(transferResponse)
      );

      // ← FIX: Safe Haven can return 400/error codes inside a 200 HTTP response.
      //         Treat anything other than responseCode "00" as a failure.
      const isSuccess =
        transferResponse?.responseCode === '00' ||
        transferResponse?.data?.responseCode === '00';

      if (!isSuccess) {
        const responseCode =
          transferResponse?.responseCode ||
          transferResponse?.data?.responseCode;
        const safeHavenMessage =
          transferResponse?.message || transferResponse?.data?.responseMessage;

        console.error(
          `[verifyOtp] ❌ Step 14 FAILED: Safe Haven rejected transfer — code: ${responseCode}, message: ${safeHavenMessage}`
        );

        // Reverse wallet debit
        console.log(
          '[verifyOtp] Reversing wallet debit for userId:',
          userId,
          'amount:',
          amount
        );
        await this.updateWallet(userId, amount);
        await transactionResult.update({ paymentStatus: 'failed' });
        console.log(
          '[verifyOtp] Wallet reversed and transaction marked failed'
        );

        // Do NOT leak gateway error to user — this is a company-side issue
        throw new BadRequestError(
          'We were unable to process your withdrawal at this time. Please contact our support team for assistance '
        );
      }

      console.log(
        '[verifyOtp] ✅ Step 14 PASSED: Transfer initiated successfully'
      );
    } catch (transferError) {
      // Only handle errors not already thrown above
      if (transferError instanceof BadRequestError) throw transferError;

      console.error(
        '[verifyOtp] ❌ Step 14 FAILED: Transfer initiation error:',
        transferError
      );
      console.log(
        '[verifyOtp] Reversing wallet debit for userId:',
        userId,
        'amount:',
        amount
      );
      await this.updateWallet(userId, amount);
      await transactionResult.update({ paymentStatus: 'failed' });
      console.log('[verifyOtp] Wallet reversed and transaction marked failed');

      throw new SystemError(
        'TransferFailed',
        'We were unable to dispense your withdrawal at this time. Please reach out to our support team and quote reference: ' +
        paymentReference
      );
    }

    // 15. Save gateway session
    console.log('[verifyOtp] Step 15: Saving gateway session...');
    const gatewaySessionId = transferResponse?.data?.sessionId;

    try {
      await transactionResult.update({
        withdrawalSessionId: gatewaySessionId,
        gatewayMeta: {
          sessionId: gatewaySessionId,
          provider: transferResponse?.data?.provider,
          providerChannel: transferResponse?.data?.providerChannel,
          providerChannelCode: transferResponse?.data?.providerChannelCode,
          status: transferResponse?.data?.status,
          transactionId: transferResponse?.data?.paymentReference,
        },
      });
    } catch (error) {
      console.log(error);
    }
    console.log('[verifyOtp] ✅ Step 15 PASSED: Gateway session saved');

    // 16. Push notification
    console.log('[verifyOtp] Step 16: Sending push notification...');
    if (user.fcmToken) {
      try {
        await this.sendToDevice(
          user.fcmToken,
          {
            title: 'Withdrawal Initiated 💸',
            body: `Your withdrawal of ₦${amount} to ${accountName} is being processed.`,
          },
          {
            type: 'WITHDRAWAL_INITIATED',
            userId: user.id,
            amount,
            reference: paymentReference,
          }
        );
        console.log('[verifyOtp] ✅ Step 16 PASSED: Push notification sent');
      } catch (notifyErr) {
        console.error(
          '[verifyOtp] ⚠️ Step 16 WARNING: Push notification failed (non-fatal):',
          notifyErr
        );
      }
    } else {
      console.log('[verifyOtp] ⚠️ Step 16 SKIPPED: No fcmToken on user');
    }

    return {
      success: true,
      message:
        'Withdrawal initiated successfully. You will be notified once completed',
      reference: paymentReference,
    };
  }
  /*
  async debitWallet(userId, amount) {
    const t = await db.sequelize.transaction();

    const user = await this.UserModel.findByPk(userId, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    if (!user) {
      await t.rollback();
      throw new NotFoundError('User not found');
    }
    try {
      let wallet = user.walletBalance;

      if (typeof wallet === 'string') {
        try {
          wallet = JSON.parse(wallet);
        } catch (e) {
          wallet = { previous: 0, current: 0 };
        }
      }

      if (!wallet || typeof wallet !== 'object') {
        wallet = { previous: 0, current: 0 };
      }

      const currentBalance = parseFloat(wallet.current ?? 0);

      if (currentBalance < amount) {
        await t.rollback();
        throw new BadRequestError('Insufficient wallet balance');
      }

      const updatedWallet = {
        previous: currentBalance,
        current: currentBalance - parseFloat(amount),
      };

      await user.update({ walletBalance: updatedWallet }, { transaction: t });

      await t.commit();

      return updatedWallet;
    } catch (err) {
      await t.rollback();
      console.error('Failed to debit wallet:', err);
      throw err;
    }
  }
  */

  async handleDeleteUserAccount(data) {
    const { targetUserId } =
      await userUtil.verifyHandleDeleteUserAccount.validateAsync(data);

    try {
      const user = await this.UserModel.findOne({
        where: { id: targetUserId, isDeleted: false },
      });

      if (!user) throw new NotFoundError('User not found');

      // Soft delete
      await user.update({
        isDeleted: true,
        disableAccount: true,
        emailAddress: `deleted_${Date.now()}_${user.emailAddress}`, // free up email
      });

      // Send final email
      try {
        await mailService.sendMail({
          to: user.emailAddress,
          subject: 'Your account has been deleted',
          templateName: 'accountDeleted',
          variables: {
            firstName: user.firstName,
          },
        });
      } catch (mailError) {
        console.error('Email notification failed:', mailError);
      }

      return { userId: targetUserId, deleted: true };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetUserOrders(data) {
    const { userId, page, limit, status, userType } =
      await userUtil.verifyHandleGetUserOrders.validateAsync(data);

    try {
      const offset = (page - 1) * limit;

      const whereCondition = {
        isDeleted: false,
        // ✅ filter by clientId or merchantId based on userType
        ...(userType === 'merchant'
          ? { merchantId: userId }
          : { clientId: userId }),
      };

      if (status) whereCondition.orderStatus = status;

      const { count, rows: orders } = await this.OrdersModel.findAndCountAll({
        where: whereCondition,
        limit,
        offset,
        order: [['createdAt', 'DESC']],
        include: [
          {
            model: this.UserModel,
            as: 'OrderMerchant',
            attributes: ['id', 'firstName', 'lastName'],
            include: [
              {
                model: MerchantProfile,
                as: 'MerchantProfile',
                attributes: ['displayName', 'imageUrl'],
                required: false,
              },
            ],
          },
          {
            model: this.UserModel,
            as: 'OrderClient',
            attributes: ['id', 'firstName', 'lastName', 'imageUrl'],
          },
        ],
      });

      const formatted = orders.map((order) => ({
        id: order.id,
        orderId: order.orderId,
        orderStatus: order.orderStatus,
        moneyStatus: order.moneyStatus,
        amountOrder: order.amountOrder,
        totalAmount: order.totalAmount,
        distance: order.distance,
        rating: order.rating,
        hasIssues: order.hasIssues,
        note: order.note,
        startTime: order.startTime,
        endTime: order.endTime,
        createdAt: order.createdAt,
        // show merchant info when fetching as client, client info when fetching as merchant
        counterparty:
          userType === 'merchant'
            ? {
              id: order.OrderClient?.id,
              name: `${order.OrderClient?.firstName} ${order.OrderClient?.lastName}`,
              image: order.OrderClient?.imageUrl || null,
            }
            : {
              id: order.OrderMerchant?.id,
              name:
                order.OrderMerchant?.MerchantProfile?.displayName ||
                `${order.OrderMerchant?.firstName} ${order.OrderMerchant?.lastName}`,
              image: order.OrderMerchant?.MerchantProfile?.imageUrl || null,
            },
      }));

      return {
        meta: {
          page,
          limit,
          total: count,
          totalPages: Math.ceil(count / limit),
        },
        userType,
        orders: formatted,
      };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }
  async handleGetUserTransactions(data) {
    const { userId, page, limit, type, startDate, endDate } =
      await userUtil.verifyHandleGetUserTransactions.validateAsync(data);

    try {
      const offset = (page - 1) * limit;

      const whereCondition = {
        userId,
        isDeleted: false,
      };

      if (type) whereCondition.transactionType = type;

      if (startDate && endDate) {
        whereCondition.createdAt = {
          [Op.between]: [new Date(startDate), new Date(endDate)],
        };
      }

      const { count, rows: transactions } =
        await this.TransactionModel.findAndCountAll({
          where: whereCondition,
          limit,
          offset,
          order: [['createdAt', 'DESC']],
        });

      const formatted = transactions.map((txn) => {
        let title, initials, direction;

        switch (txn.transactionType) {
          case 'order':
            title = 'Withdrawal Request';
            initials = 'WR';
            direction = 'outgoing';
            break;
          case 'withdrawal':
          case 'widthdrawal':
            title = 'Withdrawal';
            initials = 'WD';
            direction = 'outgoing';
            break;
          case 'fundWallet':
          case 'fundwallet':
            title = 'Wallet Funding';
            initials = 'WF';
            direction = 'incoming';
            break;
          default:
            title = 'Transaction';
            initials = 'TX';
            direction = 'unknown';
        }

        return {
          id: txn.id,
          transactionId: txn.transactionId,
          title,
          initials,
          direction,
          amount: txn.amount,
          paymentStatus: txn.paymentStatus,
          transactionType: txn.transactionType,
          date: this.formatDate(txn.createdAt),
          createdAt: txn.createdAt,
        };
      });

      return {
        meta: {
          page,
          limit,
          total: count,
          totalPages: Math.ceil(count / limit),
        },
        transactions: formatted,
      };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetBankDetails(userId) {
    try {
      const user = await this.UserModel.findByPk(userId, {
        attributes: [
          'settlementAccount',
          'bankCode',
          'bankName',
          'accountName',
        ],
      });

      if (!user) {
        throw new Error('User not found');
      }

      // If bank account not set
      if (!user.settlementAccount || !user.bankCode) {
        return {
          hasBankDetails: false,
          settlementAccount: null,
          bankCode: null,
          bankName: null,
          accountName: null,
        };
      }

      return {
        hasBankDetails: true,
        settlementAccount: user.settlementAccount,
        bankCode: user.bankCode,
        bankName: user.bankName,
        accountName: user.accountName,
      };
    } catch (error) {
      throw error;
    }
  }

  async handleUpdateMerchantStatus(data) {
    const { userId, ...updateData } =
      await userUtil.verifyHandleUpdateMerchantStatus.validateAsync(data);
    try {
      const UserModelResult = await this.UserModel.findByPk(userId);

      if (updateData.accountStatus === 'active') {
        await UserModelResult.update({
          merchantActivated: true,
        });

        const profile = await this.MerchantProfileModel.findOne({
          where: { userId: userId },
        });

        if (!profile) {
          throw new Error('Merchant profile not found');
        }

        await profile.update({ accountStatus: 'active' });

        await this.sendEmailMerchantAccountActivated(
          profile.displayName,
          UserModelResult.emailAddress
        );

        try {
          await this.sendToDevice(
            UserModelResult.fcmToken, // Assuming `userResult` is the customer
            {
              title: 'Merchant account activated',
              body: `Great news your merchant account is now active login and set your price to start taking withdrawal requests near by.`,
            },
            {
              type: event.ACTIVATED_MERCHANT_ACCOUNT,
              orderId: '', // Replace with your actual order object
              userId: userResult.id,
              sendto: user_type.CLIENT,
            }
          );
        } catch (error) {
          console.error('Error updating client wallet:', error);
        }
      } else {
        console.log('updateData', updateData.accountStatus);
        console.log('userId', userId);

        await this.MerchantProfileModel.update(
          { accountStatus: updateData.accountStatus },
          { where: { userId: userId } }
        );
      }
    } catch (error) {
      console.error('Error fetching transactions with details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleTransferMoney(data) {
    const { passCode, amount, userId, sessionId } =
      await userUtil.verifyHandleNameEnquiry.validateAsync(data);

    try {
      const userResult = await this.UserModel.findByPk(userId);

      let myPassCode = passCode + '';

      if (!(await bcrypt.compare(myPassCode, userResult.passCode))) return null;
      if (!this.gateway) {
        await this.loadGateWay();
      }
      return {};
    } catch (error) {
      console.error('Error fetching transactions with details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }
  async handleNameEnquiry(data) {
    const { userId, bankCode, accountNumber } =
      await userUtil.verifyHandleNameEnquiry.validateAsync(data);

    await this.loadGateWay();
    try {
      //console.log('this.gateway');
      //console.log(this.gateway);
      //console.log('this.gateway');

      const name = await this.gateway.nameEnquiry(bankCode, accountNumber);

      return name;
    } catch (error) {
      console.error('Error fetching transactions with details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }
  async handleGetBank(data) {
    // const { userId } = await userUtil.verifyHandleGetBank.validateAsync(data);
    try {
      await this.loadGateWay('safeHaven.gateway');
      const banks = await this.gateway.getBankList();

      return banks;
    } catch (error) {
      console.error('Error fetching transactions with details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }
  async handleDashBoardStatistic(data) {
    await userUtil.verifyHandleDashBoardStatistic.validateAsync(data);
    try {
      const userResult = await this.UserModel.count({
        where: { isEmailValid: true },
      });
      const userMerchantResult = await this.UserModel.count({
        where: { isEmailValid: true, merchantActivated: true },
      });
      const settingModelResult = await this.SettingModel.findByPk(1);
      const OrdersModelResult = await this.OrdersModel.findAll({
        where: { orderStatus: 'inProgress' },
      });

      let totalServiceCharge = 0;
      for (let order of OrdersModelResult) {
        const merchantAdsModelResult = await this.MerchantAdsModel.findOne({
          where: { userId: order.merchantId },
        });

        let pricePerThousand = await this.safeParse(
          merchantAdsModelResult.pricePerThousand
        );
        let serviceCharge = await this.safeParse(
          settingModelResult.serviceCharge
        );
        let gatewayService = await this.safeParse(
          settingModelResult.gatewayService
        );

        console.log('gatewayServicebbbbbb', gatewayService);
        console.log('gatewayServicebbbbbb', serviceCharge);
        console.log(gatewayService);

        const amountSummary = await this.getdeliveryAmountSummary(
          pricePerThousand,
          order.amountOrder,
          serviceCharge,
          gatewayService
        );

        //kkk
        totalServiceCharge +=
          amountSummary.merchantCharge +
          amountSummary.serviceCharge +
          amountSummary.amountOrder;
      }
      const orderStatusCancelled = await this.OrdersModel.count({
        where: { orderStatus: 'cancelled', isDeleted: false },
      });
      const orderStatusInProgress = await this.OrdersModel.count({
        where: { orderStatus: 'inProgress', isDeleted: false },
      });
      const orderStatusCompleted = await this.OrdersModel.count({
        where: { orderStatus: 'completed', isDeleted: false },
      });
      const adminCount = await this.AdminModel.count({
        where: { isDeleted: false },
      });

      const pendingRequest = await this.MerchantProfileModel.count({
        where: { isDeleted: false, accountStatus: 'processing' },
      });

      const onlineUserResult = await this.UserModel.count({
        where: { isEmailValid: true, isOnline: true, isDeleted: false },
      });
      const offlineUserResult = await this.UserModel.count({
        where: { isEmailValid: true, isOnline: false, isDeleted: false },
      });
      const onlineMerchantResult = await this.UserModel.count({
        where: { isEmailValid: true, merchantActivated: true, isOnline: true, isDeleted: false },
      });
      const offlineMerchantResult = await this.UserModel.count({
        where: { isEmailValid: true, merchantActivated: true, isOnline: false, isDeleted: false },
      });

      return {
        numberOfUser: userResult,
        numberOfMerchant: userMerchantResult,
        onlineUserCount: onlineUserResult,
        offlineUserCount: offlineUserResult,
        onlineMerchantCount: onlineMerchantResult,
        offlineMerchantCount: offlineMerchantResult,
        balance: settingModelResult.walletBalance,
        EscrowBalance: totalServiceCharge,
        orderStatusCancelled: orderStatusCancelled,
        orderStatusInProgress: orderStatusInProgress,
        orderStatusCompleted: orderStatusCompleted,
        adminCount: adminCount,
        pendingRequest: pendingRequest,
      };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetMyAds(data) {
    const { userId } = await userUtil.verifyHandleGetMyAds.validateAsync(data);
    try {
      const MerchantAdsModelResult = await this.MerchantAdsModel.findOne({
        where: { userId },
      });
      if (!MerchantAdsModelResult) return [];
      MerchantAdsModelResult.pricePerThousand = JSON.parse(
        MerchantAdsModelResult.pricePerThousand
      );
      return MerchantAdsModelResult;
    } catch (error) {
      console.error('Error fetching default with details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetdefaultAds(data) {
    const { userId } = await userUtil.verifyHandleGetdefaultAds.validateAsync(
      data
    );

    try {
      const MerchantAdsModelResult = await this.MerchantAdsModel.findOne({
        where: { userId },
      });

      let adsData = {};

      if (MerchantAdsModelResult) {
        adsData = {
          min: MerchantAdsModelResult.minAmount,
          max: MerchantAdsModelResult.maxAmount,
          breaks: this.safeParse(MerchantAdsModelResult.pricePerThousand),
        };
      } else {
        const settingModelResult = await this.SettingModel.findByPk(1);
        const settingModelResultParsed = this.safeParse(
          settingModelResult.defaultAds
        );

        adsData = {
          min: 1000,
          max: 10000,
          breaks: settingModelResultParsed,
        };
      }

      return adsData;
    } catch (error) {
      console.error('Error fetching default with details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleManageBreakPoint(data) {
    const { userId, action, breakPoint } =
      await userUtil.verifyHandleManageBreakPoint.validateAsync(data);

    try {
      const setting = await this.SettingModel.findByPk(1);

      if (!setting) {
        throw new Error('Settings not found');
      }
      console.log('action', action);
      await setting.update({ breakPoint });
      return { message: 'Breakpoints updated successfully' };

      // Unknown action
      // throw new Error('Invalid action. Use "get" or "update".');
    } catch (error) {
      console.error('Error handling breakPoint:', error);
      throw new SystemError(error.name, error.parent || error.message);
    }
  }

  safeParse(input) {
    if (typeof input === 'string') {
      try {
        return JSON.parse(input);
      } catch (e) {
        console.error('Failed to parse:', e);
        return {};
      }
    }
    return input || {};
  }
  async handleSubmitComplain(data) {
    const { userId } = await userUtil.verifyHandleSubmitComplain.validateAsync(
      data
    );
    await this.ComplaintModel.create({});
    try {
    } catch (error) {
      console.error('Error fetching transactions with details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleUpdateMerchantVerificationProcess(data) {
    const { userId, markVerification } =
      await userUtil.verifyHandleSetMerchantAccountStatus.validateAsync(data);
    try {
      const UserModelResult = await this.UserModel.findOne({
        where: { userId },
      });
      if (markVerification === 'NinVerified') {
        await UserModelResult.update({ isNinVerified: true });
      } else if (markVerification === 'FaceVerified') {
        await UserModelResult.update({ isFaceVerified: true });
      } else if (markVerification === 'DisplayNameMerchantSet') {
        await UserModelResult.update({ isDisplayNameMerchantSet: true });
      }
    } catch (error) {
      console.error('Error fetching transactions with details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }
  async handleSetWithdrawalBank(data) {
    const {
      userId,
      settlementAccount,
      bankCode,
      bankName,
      accountName,
      sessionId,
    } = await userUtil.verifyHandleSetWithdrawalBank.validateAsync(data);

    const user = await this.UserModel.findOne({
      where: { id: userId, isDeleted: false },
    });

    if (!user) {
      throw new Error('User not found');
    }
    try {
      // Find user

      // Update bank details
      await user.update({
        settlementAccount,
        bankCode,
        bankName,
        accountName,
        nameEnquiryReference: sessionId,
      });

      return {
        message: 'Withdrawal bank details updated successfully',
        bankDetails: {
          settlementAccount: user.settlementAccount,
          bankCode: user.bankCode,
          bankName: user.bankName,
        },
      };
    } catch (error) {
      console.error('Error updating withdrawal bank:', error);
      throw new SystemError(error.message);
    }
  }

  async handleGetTransactionHistory(data) {
    const { userId, limit, startDate, endDate } =
      await userUtil.verifyHandleGetTransactionHistory.validateAsync(data);
    try {
      // Define date filter if provided
      const dateFilter =
        startDate && endDate
          ? {
            createdAt: {
              [Op.between]: [new Date(startDate), new Date(endDate)],
            },
          }
          : {};

      // Query transactions
      const transactions = await this.TransactionModel.findAll({
        where: {
          isDeleted: false,
          userId,
          // transactionType: 'order',
          ...(dateFilter && { ...dateFilter }),
        },
        limit: startDate && endDate ? undefined : limit,
        include: [
          {
            model: this.OrdersModel,
            as: 'TransactionOrder',
            where: { isDeleted: false },
            include: [
              {
                model: this.UserModel,
                as: 'OrderMerchant',
                attributes: ['firstName', 'lastName', 'emailAddress', 'tel'],
              },
            ],
          },
        ],
        order: [['createdAt', 'DESC']],
      });

      return transactions.map((transaction) => ({
        id: transaction.id,
        amount: transaction.amount,
        paymentStatus: transaction.paymentStatus,
        transactionType: transaction.transactionType,
        orderDetails: transaction.Order
          ? {
            id: transaction.Order.id,
            amountOrder: transaction.Order.amountOrder,
            totalAmount: transaction.Order.totalAmount,
            orderStatus: transaction.Order.orderStatus,
          }
          : null,
        merchantDetails: transaction.Order?.Merchant
          ? {
            firstName: transaction.Order.merchantOrder.firstName,
            lastName: transaction.Order.merchantOrder.lastName,
            emailAddress: transaction.Order.merchantOrder.emailAddress,
            tel: transaction.Order.merchantOrder.tel,
            profile: transaction.Order.merchantOrder.MerchantProfile || null,
          }
          : null,
      }));
    } catch (error) {
      console.error('Error fetching transactions with details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetGeneralTransaction(data) {
    const {
      userId,
      limit,
      offset = 0,
      startDate,
      endDate,
    } = await userUtil.verifyHandleGetGeneralTransactionHistory.validateAsync(
      data
    );

    try {
      // Define date filter if provided
      const dateFilter =
        startDate && endDate
          ? {
            createdAt: {
              [Op.between]: [new Date(startDate), new Date(endDate)],
            },
          }
          : {};

      // Query transactions with pagination and latest-first ordering
      const transactions = await this.TransactionModel.findAll({
        where: {
          isDeleted: false,
          userId,
          ...(dateFilter && { ...dateFilter }),
        },
        order: [['createdAt', 'DESC']],
        limit,
        offset,
      });

      // Format each transaction
      const formattedTransactions = transactions.map((txn) => {
        let type, title, initials;

        switch (txn.transactionType) {
          case 'order':
            type = 'outgoing';
            title = 'Withdrawal Request';
            initials = 'WR';
            break;
          case 'withdrawal':
          case 'widthdrawal':
            type = 'outgoing';
            title = 'Withdrawal';
            initials = 'WD';
            break;
          case 'fundWallet':
          case 'fundwallet':
            type = 'incoming';
            title = 'Wallet Funding';
            initials = 'WF';
            break;
          default:
            type = 'unknown';
            title = 'Transaction';
            initials = 'TX';
        }

        return {
          id: txn.transactionId,
          title,
          initials,
          date: `${this.formatDate(txn.createdAt)}`,
          type,
          amount: `${txn.amount} ₦`,
          paymentStatus: txn.paymentStatus,
        };
      });

      return formattedTransactions;
    } catch (error) {
      console.error('Error fetching transactions with details:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  formatDate(date) {
    const d = new Date(date);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0'); // Months are 0-indexed
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  async handleGetTransactionHistoryOrder(data) {
    const { userId, startDate, endDate } =
      await userUtil.verifyHandleGetTransactionHistoryOrder.validateAsync(data);

    try {
      const dateFilter =
        startDate && endDate
          ? {
            createdAt: {
              [Op.between]: [new Date(startDate), new Date(endDate)],
            },
          }
          : {};

      // Query transactions
      const transactions = await Transaction.findAll({
        where: {
          isDeleted: false,
          userId,
          transactionType: 'order',
          ...dateFilter, // ✅ Correct usage of dateFilter
        },
        limit: startDate && endDate ? undefined : 15, // Limit to 15 if no date range provided
        include: [
          {
            model: this.OrdersModel,
            as: 'OrderTransaction',
            where: { isDeleted: false },
            required: false,
            include: [
              {
                model: this.UserModel,
                as: 'OrderMerchant',
                required: true,
                attributes: ['id'],
                include: [
                  {
                    model: MerchantProfile,
                    as: 'MerchantProfile',
                    attributes: ['id', 'displayName', 'imageUrl'],
                  },
                ],
              },
            ],
          },
        ],
        order: [['createdAt', 'DESC']],
      });

      // console.log('transactions', transactions[0].OrderTransaction);
      // Transform and return data
      return transactions.map((transaction) => ({
        id: transaction.id,
        amount: transaction.amount,
        paymentStatus: transaction.paymentStatus,
        transactionType: transaction.transactionType,
        orderDetails: transaction.OrderTransaction
          ? {
            id: transaction.OrderTransaction.orderId,
            amountOrder: transaction.OrderTransaction.amountOrder,
            totalAmount: transaction.OrderTransaction.totalAmount,
            orderStatus: transaction.OrderTransaction.orderStatus,
          }
          : null,
        merchantDetails: transaction.OrderTransaction?.OrderMerchant
          .MerchantProfile
          ? {
            name: transaction.OrderTransaction.OrderMerchant.MerchantProfile
              .displayName,
            imageUrl:
              transaction.OrderTransaction.OrderMerchant.MerchantProfile
                .imageUrl,
          }
          : null,
      }));
    } catch (error) {
      console.error('Error fetching transactions with details:', error);
      throw new SystemError(error.name, error.parent || error.message);
    }
  }

  async handleverifyCompleteOrder(data) {
    try {
      const { userId, orderId, hash } =
        await userUtil.verifyHandleverifyCompleteOrder.validateAsync(data);

      let orderResult = await this.OrdersModel.findByPk(orderId);
      if (!orderResult) {
        orderResult = await this.OrdersModel.findOne({
          where: { orderId: orderId },
        });
      }
      if (!orderResult) {
        throw new NotFoundError(
          `Withdrawal request with ID ${orderId} not found.`
        );
      }

      if (orderResult.orderStatus === 'completed') {
        throw new ConflictError(
          `Withdrawal request marked as completed already.`
        );
      } else if (
        orderResult.orderStatus === 'cancelled' ||
        orderResult.orderStatus === 'rejected'
      ) {
        throw new ConflictError(
          `Withdrawal request marked as ${orderResult.orderStatus} already.`
        );
      }

      const userResult = await this.UserModel.findByPk(orderResult.clientId);
      const userResult2 = await this.UserModel.findByPk(orderResult.merchantId);

      if (!userResult) {
        throw new NotFoundError(
          `Client with ID ${orderResult.clientId} not found.`
        );
      }

      const hashOrderId =
        orderResult.orderType === 'special'
          ? orderResult.requestId || orderResult.orderId
          : orderResult.orderId;

      const unConvertedHash = this.rawOrderHash(
        orderResult.clientId,
        orderResult.merchantId,
        userResult.password,
        hashOrderId
      );

      const isValidHash = await bcrypt.compare(unConvertedHash, hash);
      if (!isValidHash) {
        throw new BadRequestError('The provided hash is invalid or tampered.');
      }

      // ── Separate Settlement Logic based on orderType ('normal' vs 'special') ──
      let settlementResult;
      if (orderResult.orderType === 'special') {
        settlementResult = await this._settleSpecialOrderMoney(
          orderResult,
          userResult,
          userResult2
        );
      } else {
        settlementResult = await this._settleNormalOrderMoney(
          orderResult,
          userResult,
          userResult2
        );
      }

      // 🔔 Push notification (non-blocking)
      if (userResult?.fcmToken) {
        try {
          await this.sendToDevice(
            userResult.fcmToken,
            {
              title: 'Withdrawal Request Completed ✅',
              body: 'Your withdrawal request has been successfully completed.',
            },
            {
              type: event.ORDER_COMPLETED,
              orderId: orderResult.id,
              userId: userResult.id,
              sendto: user_type.CLIENT,
            }
          );
        } catch (notifyErr) {
          console.error('Notification failed (complete order):', notifyErr);
        }
      }
      if (userResult2?.fcmToken) {
        try {
          await this.sendToDevice(
            userResult2.fcmToken,
            {
              title: 'Withdrawal Request Completed ✅',
              body: 'Your withdrawal request has been successfully completed.',
            },
            {
              type: event.ORDER_COMPLETED,
              orderId: orderResult.id,
              userId: userResult2.id,
              sendto: user_type.MERCHANT,
            }
          );
        } catch (notifyErr) {
          console.error('Notification failed (complete order):', notifyErr);
        }
      }

      return settlementResult;
    } catch (error) {
      console.error('handleverifyCompleteOrder Error:', error);

      if (
        error instanceof SystemError ||
        error.name === 'NotFoundError' ||
        error.name === 'BadRequestError' ||
        error.name === 'ConflictError'
      ) {
        throw error;
      }

      throw new SystemError(
        'UnexpectedError',
        error.message || 'An unexpected error occurred.'
      );
    }
  }

  // ─── Settlement Helper: Normal Cash Order ─────────────────────────
  async _settleNormalOrderMoney(orderResult, userResult, userResult2) {
    const MerchantAdsModelResult = await this.MerchantAdsModel.findOne({
      where: { userId: orderResult.merchantId },
    });
    if (!MerchantAdsModelResult) {
      throw new NotFoundError('No ad found for this merchant.');
    }

    const priceData = this.convertToJson(
      MerchantAdsModelResult.pricePerThousand
    );
    const settingResult = await this.SettingModel.findByPk(1);
    if (!settingResult) {
      throw new SystemError('SettingsNotFound', 'System settings not found.');
    }

    const serviceCharge = this.convertToJson(settingResult.serviceCharge);
    const gatewayService = this.convertToJson(settingResult.gatewayService);

    const getdeliveryAmountSummary = await this.getdeliveryAmountSummary(
      priceData,
      orderResult.amountOrder,
      serviceCharge,
      gatewayService
    );

    // 💸 Merchant Payout: merchant charge + order amount
    const merchantPayOut =
      getdeliveryAmountSummary.merchantCharge +
      getdeliveryAmountSummary.amountOrder;

    // 💸 Company Commission: system service charge
    const companyCommission = getdeliveryAmountSummary.serviceCharge;

    // 💸 Update Merchant Wallet
    await this.updateWallet(orderResult.merchantId, merchantPayOut);

    // 💸 Update Company / Admin Wallet
    await this.updateAdminWallet(1, companyCommission);

    // ✅ Mark normal order completed
    await orderResult.update({
      orderStatus: 'completed',
      moneyStatus: 'received',
      completedAt: new Date(),
    });

    return {
      orderType: 'normal',
      orderId: orderResult.orderId,
      merchantId: orderResult.merchantId,
      merchantPayOut,
      companyCommission,
      settlementStatus: 'completed',
    };
  }

  // ─── Settlement Helper: Special Withdrawal Order ───────────────────
  async _settleSpecialOrderMoney(orderResult, userResult, userResult2) {
    const sequelize = this.UserModel.sequelize;

    // 💸 Execute atomic special withdrawal settlement (merchant money + company money)
    await this._swSettleFunds(orderResult, sequelize);

    // Refresh model state for updated status
    await orderResult.reload();

    return {
      orderType: 'special',
      orderId: orderResult.orderId,
      requestId: orderResult.requestId,
      merchantId: orderResult.merchantId,
      merchantCharge: orderResult.merchantCharge,
      transportationCharge: orderResult.transportationCharge,
      companyCharge: orderResult.companyCharge,
      chargeBearer: orderResult.chargeBearer,
      settlementStatus: 'completed',
    };
  }
  /*
  async handleGetChargeSummary(data) {
    const { amount, userId, userId2 } =
      await userUtil.verifyHandleGetChargeSummary.validateAsync(data);
    try {
      const MerchantAdsModelResult = await this.MerchantAdsModel.findOne({
        where: { userId: userId2 },
      });

      if (!MerchantAdsModelResult)
        throw new NotFoundError(
          'Merchant ads not found, check if it has been created'
        );

      const settingModelResult = await this.SettingModel.findByPk(1);
      if (!settingModelResult)
        throw new NotFoundError(
          'admin Setting not found check if admin setting has been created'
        );

      let pricePerThousand = MerchantAdsModelResult.pricePerThousand;
      let serviceCharge = settingModelResult.serviceCharge;
      let gatewayService = settingModelResult.gatewayService;

      if (typeof gatewayService === 'string') {
        try {
          gatewayService = JSON.parse(gatewayService);
        } catch (e) {
          console.error('Failed to parse gatewayService:', e);
        }
      }

      if (typeof serviceCharge === 'string') {
        try {
          serviceCharge = JSON.parse(serviceCharge);
        } catch (e) {
          console.error('Failed to parse serviceCharge:', e);
        }
      }
      if (typeof pricePerThousand === 'string') {
        try {
          pricePerThousand = JSON.parse(pricePerThousand);
        } catch (e) {
          console.error('Failed to parse pricePerThousand:', e);
        }
      }

      const getdeliveryAmountSummary = await this.getdeliveryAmountSummary(
        pricePerThousand,
        amount,
        serviceCharge,
        gatewayService
      );
      return getdeliveryAmountSummary;
    } catch (error) {
      throw new SystemError(error.name, error.parent);
    }
  }
  */

  async handleGetChargeSummary(data) {
    const { amount, userId, userId2 } =
      await userUtil.verifyHandleGetChargeSummary.validateAsync(data);

    //console.log('[getChargeSummary] START', { amount, userId, userId2 });

    try {
      const MerchantAdsModelResult = await this.MerchantAdsModel.findOne({
        where: { userId: userId2 },
      });

      // console.log('[getChargeSummary] MerchantAdsModelResult', MerchantAdsModelResult?.dataValues ?? null);

      if (!MerchantAdsModelResult)
        throw new NotFoundError(
          'Merchant ads not found, check if it has been created'
        );

      const settingModelResult = await this.SettingModel.findByPk(1);

      //  console.log('[getChargeSummary] settingModelResult', settingModelResult?.dataValues ?? null);

      if (!settingModelResult)
        throw new NotFoundError(
          'admin Setting not found check if admin setting has been created'
        );

      // ---- safe JSON parse helper ----
      const safeParse = (value, fieldName) => {
        if (value === null || value === undefined) {
          // console.warn(`[getChargeSummary] ${fieldName} is null/undefined`);
          return null;
        }
        if (typeof value !== 'string') return value; // already parsed
        try {
          return JSON.parse(value);
        } catch (e) {
          console.error(
            `[getChargeSummary] Failed to parse ${fieldName}:`,
            value,
            e
          );
          return null; // instead of silently returning broken string
        }
      };

      const pricePerThousand = safeParse(
        MerchantAdsModelResult.pricePerThousand,
        'pricePerThousand'
      );
      const serviceCharge = safeParse(
        settingModelResult.serviceCharge,
        'serviceCharge'
      );
      const gatewayService = safeParse(
        settingModelResult.gatewayService,
        'gatewayService'
      );

      /*  console.log('[getChargeSummary] PARSED VALUES', {
      pricePerThousand,
      serviceCharge,
      gatewayService,
      amount,
    });*/

      // ---- guard against null values that would crash getdeliveryAmountSummary ----
      if (pricePerThousand === null || pricePerThousand === undefined)
        throw new NotFoundError(
          'pricePerThousand is missing or invalid on MerchantAds'
        );
      if (serviceCharge === null || serviceCharge === undefined)
        throw new NotFoundError(
          'serviceCharge is missing or invalid on admin Setting'
        );
      if (gatewayService === null || gatewayService === undefined)
        throw new NotFoundError(
          'gatewayService is missing or invalid on admin Setting'
        );

      const getdeliveryAmountSummary = await this.getdeliveryAmountSummary(
        pricePerThousand,
        amount,
        serviceCharge,
        gatewayService
      );

      //  console.log('[getChargeSummary] RESULT', getdeliveryAmountSummary);

      return getdeliveryAmountSummary;
    } catch (error) {
      /*
    console.error('[getChargeSummary] ERROR', {
      name: error.name,
      message: error.message,
      parent: error.parent,
      stack: error.stack,
    });
    */

      // preserve NotFoundError instead of swallowing it into a generic SystemError
      if (error.name === 'NotFoundError') throw error;

      throw new SystemError(error.name, error.message); // use message not parent (parent is Sequelize-only)
    }
  }

  async handleMakeOrderPayment(data) {
    const sequelize = this.UserModel.sequelize;
    let validatedData;

    try {
      validatedData = await userUtil.verifyHandleMakeOrderPayment.validateAsync(
        data
      );
    } catch (err) {
      throw new BadRequestError('Invalid input: ' + err.message);
    }

    const { userId, userId2, amount, amountOrder } = validatedData;

    let newOrder, userResult, merchantUser;

    await sequelize.transaction(async (t) => {
      // 1. Fetch and validate User

      userResult = await this.UserModel.findByPk(userId, { transaction: t });
      if (!userResult) throw new NotFoundError('User not found');

      // Parse wallet safely
      let userWallet = { current: 0, previous: 0 };
      try {
        userWallet =
          typeof userResult.walletBalance === 'string'
            ? JSON.parse(userResult.walletBalance)
            : userResult.walletBalance || { current: 0, previous: 0 };
      } catch (e) {
        console.error('Error parsing user walletBalance:', e);
        throw new SystemError('Corrupt user wallet data');
      }

      const currentUserBalance = Number(userWallet.current) || 0;
      if (currentUserBalance < amount) {
        throw new BadRequestError('Insufficient balance');
      }

      // 2. Fetch and validate Merchant Ad
      const merchantAd = await this.MerchantAdsModel.findOne({
        where: { userId: userId2 },
        transaction: t,
      });
      if (!merchantAd) throw new NotFoundError('Merchant ads not found');

      // 3. Fetch Setting
      const settingModelResult = await this.SettingModel.findByPk(1, {
        transaction: t,
      });
      if (!settingModelResult)
        throw new SystemError('System settings not found');

      // 4. Update User wallet
      const updatedUserWallet = {
        previous: currentUserBalance,
        current: currentUserBalance - amount,
      };
      await userResult.update(
        { walletBalance: updatedUserWallet },
        { transaction: t }
      );

      // Consume promotional credit if this normal order spends promo funds
      await this.consumePromoCreditOnSpend(
        userId,
        amount,
        currentUserBalance,
        t
      );

      // 5. Update Setting wallet (service charge)
      let settingWallet = { previous: 0, current: 0 };
      try {
        settingWallet =
          typeof settingModelResult.walletBalance === 'string'
            ? JSON.parse(settingModelResult.walletBalance)
            : settingModelResult.walletBalance || { previous: 0, current: 0 };
      } catch (e) {
        console.log('Error parsing setting walletBalance:', e);
        throw new SystemError('Corrupt setting wallet data');
      }

      const previousSettingBalance = Number(settingWallet.current) || 0;

      let pricePerThousand = await this.safeParse(merchantAd.pricePerThousand);
      let serviceCharge = await this.safeParse(
        settingModelResult.serviceCharge
      );
      let gatewayService = await this.safeParse(
        settingModelResult.gatewayService
      );

      const amountSummary = await this.getdeliveryAmountSummary(
        pricePerThousand,
        amountOrder,
        serviceCharge,
        gatewayService
      );

      const updatedSettingWallet = {
        previous: previousSettingBalance,
        current: previousSettingBalance + amountSummary.serviceCharge,
      };
      await settingModelResult.update(
        { walletBalance: updatedSettingWallet },
        { transaction: t }
      );

      // 6. Log Transaction
      const transactionResult = await this.TransactionModel.create(
        {
          userId,
          transactionId: authService.generateOrderId('NG_TX', 10),
          merchantId: userId2,
          orderAmount: amountOrder,
          amount,
          transactionType: 'order',
          paymentStatus: 'successful',
          transactionFrom: 'wallet',
        },
        { transaction: t }
      );

      // 7. Create Order
      const orderID = authService.generateOrderId('NG', 10);
      newOrder = await this.OrdersModel.create(
        {
          orderStatus: 'pending',
          moneyStatus: 'received',
          orderId: orderID,
          clientId: userId,
          merchantId: userId2,
          amountOrder,
          totalAmount:
            amountSummary.merchantCharge +
            amountSummary.serviceCharge +
            amountSummary.amountOrder,
          qrCodeHash: await this.getQRCodeHash(
            userId,
            userId2,
            userResult.password,
            orderID
          ),
          transactionId: transactionResult.id,
        },
        { transaction: t }
      );

      // Prepare merchant user for later notification
      merchantUser = await this.UserModel.findByPk(userId2, { transaction: t });
    });

    // 🔔 Send push notification outside the transaction
    if (merchantUser && merchantUser.fcmToken) {
      try {
        await this.sendToDevice(
          merchantUser.fcmToken,
          {
            title: 'New Withdrawal Request Alert 🚀',
            body: `You’ve received a new withdrawal request from ${userResult.firstName}. Open the app to accept it.`,
          },
          {
            type: event.NEW_ORDER,
            orderId: newOrder.orderId,
            userId: userResult.id,
            sendto: user_type.MERCHANT,
          }
        );
      } catch (notificationError) {
        console.warn('Push notification failed:', notificationError);
        // Do not throw — just log and continue
      }
    }

    return {
      success: true,
      message: 'Withdrawal request payment processed successfully',
    };
  }

  async handleConfirmTransfer(data) {
    const { transactionId } =
      await userUtil.verifyHandleConfirmTransfer.validateAsync(data);
    // try {
    const TransactionModelResult = await this.TransactionModel.findOne({
      where: { transactionId },
    });
    if (!TransactionModelResult)
      throw new NotFoundError('Transaction not found');

    if (TransactionModelResult.paymentStatus === 'successful') {
      return;
    }
    throw new BadRequestError('Payment not yet confirmed'); // or whatever your error class is

    /*      
      const OrderModelResult = await this.OrdersModel.findOne({
        where: { id: TransactionModelResult.orderId },
      });

      if (!OrderModelResult) throw new NotFoundError('Withdrawal request not found');
     await OrderModelResult.update({ orderStatus: 'completed' });  */
    // } catch (error) {
    // throw new SystemError(error.name, error.parent);
    //}
  }

  async handleGenerateAccountVirtual(data) {
    const { amount, userId, userId2, type, orderAmount } =
      await userUtil.verifyHandleGenerateAccountVirtual.validateAsync(data);

    const settingModelResult = await this.SettingModel.findByPk(1);
    if (!settingModelResult) throw new NotFoundError('Setting not found');
    await this.loadGateWay('safeHaven.gateway');

    try {
      if (settingModelResult.activeGateway === 'safeHaven.gateway') {
        if (type == 'fundWallet') {
          const sessionIdVirtualAcct = `session${Date.now()}-${Math.floor(
            Math.random() * 100000
          )}`;

          const transactionId = authService.generateOrderId('NG_TX', 10);
          const transactionModelResult = await this.TransactionModel.create({
            userId,
            amount,
            transactionId,
            transactionType: 'fundWallet',
            paymentStatus: 'pending',
            transactionFrom: 'external',
            sessionIdVirtualAcct,
          });

          let generateVirtualAccountResult;

          if (process.env.NODE_ENV === 'production') {
            generateVirtualAccountResult =
              await this.gateway.createVirtualAccount(
                this.validFor,
                'Fixed',
                amount,
                settingModelResult.callbackUrl,
                transactionId
              );
          } else {
            generateVirtualAccountResult = {
              bankName: 'kuda',
              accountNumber: '1111111111111',
              accountName: 'chinaza ogbonna',
              sessionId: sessionIdVirtualAcct,
              amount: amount,
              countDown: 60,
              id: `dummy-${transactionId}`,
            };
          }

          transactionModelResult.virtualAccountId =
            generateVirtualAccountResult.id;

          // -----------------------------
          // SEND NOTIFICATION
          // -----------------------------
          const userResult = await this.UserModel.findByPk(userId);

          if (userResult?.fcmToken) {
            try {
              await this.sendToDevice(
                userResult.fcmToken,
                {
                  title: 'Wallet Funding Started 💰',
                  body: `Transfer ₦${amount} to the provided account to fund your wallet.`,
                },
                {
                  type: event.GENERATE_ACCOUNT_VIRTUAL,
                  userId: userResult.id,
                  transactionId,
                  amount,
                  bankName: generateVirtualAccountResult.bankName,
                  accountNumber: generateVirtualAccountResult.accountNumber,
                  accountName: generateVirtualAccountResult.accountName,
                  sessionId: sessionIdVirtualAcct,
                  sendto: user_type.CLIENT,
                }
              );
            } catch (error) {
              console.error('Notification failed (fundWallet):', error);
            }
          }

          await transactionModelResult.save();
          return { ...generateVirtualAccountResult, transactionId };
        } else {
          const sessionIdVirtualAcct = `session${Date.now()}-${Math.floor(
            Math.random() * 100000
          )}`;

          const transactionId = authService.generateOrderId('NG_TX', 10);

          let generateVirtualAccountResult;

          if (process.env.NODE_ENV === 'production') {
            generateVirtualAccountResult =
              await this.gateway.createVirtualAccount(
                this.validFor,
                'Fixed',
                amount,
                settingModelResult.callbackUrl,
                transactionId
              );
          } else {
            generateVirtualAccountResult = {
              bankName: 'kuda',
              accountNumber: '393939939393',
              accountName: 'chinaza ogbonna',
              sessionId: sessionIdVirtualAcct,
              id: `dummy-${transactionId}`,
            };
          }

          const transactionModelResult = await this.TransactionModel.create({
            userId,
            amount,
            transactionId,
            transactionType: 'order',
            paymentStatus: 'pending',
            transactionFrom: 'external',
            merchantId: userId2,
            sessionIdVirtualAcct,
            orderAmount,
          });

          transactionModelResult.virtualAccountId =
            generateVirtualAccountResult.id;
          await transactionModelResult.save();

          // -----------------------------
          // SEND NOTIFICATION
          // -----------------------------
          const userResult = await this.UserModel.findByPk(userId);

          if (userResult?.fcmToken) {
            try {
              await this.sendToDevice(
                userResult.fcmToken,
                {
                  title: 'Complete Your Payment 🧾',
                  body: `Transfer ₦${amount} to the provided account to complete your withdrawal request.`,
                },
                {
                  type: event.ORDER_PAYMENT,
                  transactionId: transactionModelResult.id,
                  merchantId: userId2,
                  amount,
                  bankName: generateVirtualAccountResult.bankName,
                  accountNumber: generateVirtualAccountResult.accountNumber,
                  accountName: generateVirtualAccountResult.accountName,
                  sessionId: sessionIdVirtualAcct,
                  sendto: user_type.CLIENT,
                  userId: userResult.id,
                }
              );
            } catch (error) {
              console.error('Notification failed (withdrawal request payment):', error);
            }
          }

          return { ...generateVirtualAccountResult, transactionId };
        }
      }
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  /*
  async handleGenerateAccountVirtual(data) {
    const { amount, userId, userId2, type, orderAmount } =
      await userUtil.verifyHandleGenerateAccountVirtual.validateAsync(data);

    const settingModelResult = await this.SettingModel.findByPk(1);
    if (!settingModelResult) throw new NotFoundError('Setting not found');
    await this.loadGateWay('safeHaven.gateway');
    try {
      if (settingModelResult.activeGateway === 'safeHaven.gateway') {
        if (type == 'fundWallet') {
          const sessionIdVirtualAcct = `session${Date.now()}-${Math.floor(
            Math.random() * 100000
          )}`;

          const transactionId = authService.generateOrderId('NG_TX', 10);
          const transactionModelResult = await this.TransactionModel.create({
            userId,
            amount,
            transactionId: transactionId,
            transactionType: 'fundWallet',
            paymentStatus: 'pending',
            transactionFrom: 'external',
            sessionIdVirtualAcct,
          });
          /*
          const generateVirtualAccountResult = {
            bankName: 'kuda',
            accountNumber: '1111111111111',
            accountName: 'chinaza ogbonna',
            sessionId: sessionIdVirtualAcct,
            countDown: 60,
          };
*/
  // return generateVirtualAccountResult;

  /*
          const generateVirtualAccountResult =
            await this.gateway.createVirtualAccount(
              this.validFor,
              'Fixed',
              amount,
              settingModelResult.callbackUrl,
              transactionId
            );

          transactionModelResult.virtualAccountId =
            generateVirtualAccountResult.id;

          // console.log(generateVirtualAccountResult);
          // -----------------------------
          // SEND NOTIFICATION
          // -----------------------------
          const userResult = await this.UserModel.findByPk(userId);

          if (userResult?.fcmToken) {
            try {
              await this.sendToDevice(
                userResult.fcmToken,
                {
                  title: 'Wallet Funding Started 💰',
                  body: `Transfer ₦${amount} to the provided account to fund your wallet.`,
                },
                {
                  type: event.GENERATE_ACCOUNT_VIRTUAL,
                  userId: userResult.id,
                  transactionId: transactionId,
                  amount,
                  bankName: generateVirtualAccountResult.bankName,
                  accountNumber: generateVirtualAccountResult.accountNumber,
                  accountName: generateVirtualAccountResult.accountName,
                  sessionId: sessionIdVirtualAcct,
                  sendto: user_type.CLIENT,
                }
              );
            } catch (error) {
              console.error('Notification failed (fundWallet):', error);
            }
          }
          transactionModelResult.save();
          return { ...generateVirtualAccountResult, transactionId };
        } else {
          const sessionIdVirtualAcct = `session${Date.now()}-${Math.floor(
            Math.random() * 100000
          )}`;

          /*
          const generateVirtualAccountResult = {
            bankName: 'kuda',
            accountNumber: '393939939393',
            accountName: 'chinaza ogbonna',
            sessionId: sessionIdVirtualAcct,
          };
          */
  /*
          const transactionId = authService.generateOrderId('NG_TX', 10);

          const generateVirtualAccountResult =
            await this.gateway.createVirtualAccount(
              this.validFor,
              'Fixed',
              amount,
              settingModelResult.callbackUrl,
              transactionId
            );

          const transactionModelResult = await this.TransactionModel.create({
            userId,
            amount,
            transactionId: transactionId,
            transactionType: 'order',
            paymentStatus: 'pending',
            transactionFrom: 'external',
            merchantId: userId2,
            sessionIdVirtualAcct,
            orderAmount,
          });

          transactionModelResult.virtualAccountId =
            generateVirtualAccountResult.id;
          // -----------------------------
          // SEND NOTIFICATION
          // -----------------------------
          const userResult = await this.UserModel.findByPk(userId);

          if (userResult?.fcmToken) {
            try {
              await this.sendToDevice(
                userResult.fcmToken,
                {
                  title: 'Complete Your Payment 🧾',
                  body: `Transfer ₦${amount} to the provided account to complete your withdrawal request.`,
                },
                {
                  type: event.ORDER_PAYMENT,
                  transactionId: transactionModelResult.id,
                  merchantId: userId2,
                  amount,
                  bankName: generateVirtualAccountResult.bankName,
                  accountNumber: generateVirtualAccountResult.accountNumber,
                  accountName: generateVirtualAccountResult.accountName,
                  sessionId: sessionIdVirtualAcct,
                  sendto: user_type.CLIENT,
                  userId: userResult.id,
                }
              );
            } catch (error) {
              console.error('Notification failed (withdrawal request payment):', error);
            }
          }

          // return generateVirtualAccountResult;

          return { ...generateVirtualAccountResult, transactionId };

          /*const generateVirtualAccountResult =
            await this.gateway.generateVirtualAccount(
              this.validFor,
              amount,
              settingModelResult.callbackUrl,
              transactionModelResult.id
            );

          return generateVirtualAccountResult;*/
  /*
        }

      

        return generateVirtualAccountResult;
      }
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }
  */

  async handleGetMyOrders(data) {
    const { userId, userType, type } =
      await userUtil.verifyHandleGetMyOrders.validateAsync(data);
    console.log(userId);
    console.log(userId);
    console.log(userId);
    console.log(userId);
    console.log(userId);
    let orderResult;
    try {
      // Fetch orders based on user type and order type
      if (userType === 'client') {
        if (type === 'active') {
          orderResult = await this.OrdersModel.findAll({
            where: {
              clientId: userId,
              orderStatus: {
                [Op.or]: ['inProgress', 'pending'],
              },
            },
          });
        } else if (type === 'completed') {
          orderResult = await this.OrdersModel.findAll({
            where: {
              clientId: userId,
              orderStatus: 'completed',
            },
          });
        }
      } else if (userType === 'merchant') {
        if (type === 'active') {
          orderResult = await this.OrdersModel.findAll({
            where: {
              merchantId: userId,
              orderStatus: {
                [Op.or]: ['inProgress', 'pending'],
              },
            },
          });
        } else if (type === 'completed') {
          orderResult = await this.OrdersModel.findAll({
            where: {
              merchantId: userId,
              orderStatus: 'completed',
            },
          });
        } else if (type === 'all') {
          orderResult = await this.OrdersModel.findAll({
            where: {
              merchantId: userId,
            },
          });
        }
      }

      // Process and enrich each order
      for (const order of orderResult) {
        const clientDetails = await this.getUserDetails(order.clientId);
        const merchantDetails = await this.getUserDetails(order.merchantId);

        order.clientDetails = clientDetails;
        order.merchantDetails = merchantDetails;

        // Calculate distance in meters
        const distance = this.calculateDistance(
          clientDetails.lat,
          clientDetails.lng,
          merchantDetails.lat,
          merchantDetails.lng
        );
        order.distance = distance;

        // Estimate delivery time (in minutes)
        const estimatedDeliveryTime = this.getEstimatedDeliveryTimeByFoot(
          distance / 1000
        );
        order.transactionTime = estimatedDeliveryTime;
      }

      console.log(orderResult);
      return orderResult;
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  // Estimate delivery time by foot (distance in kilometers)
  getEstimatedDeliveryTimeByFoot(distanceInKm) {
    const walkingSpeedKmPerHour = 5; // average walking speed
    const timeInHours = distanceInKm / walkingSpeedKmPerHour;
    const timeInMinutes = Math.round(timeInHours * 60); // convert to minutes
    return `${timeInMinutes} min`;
  }

  async handleGetChatHistory(data) {
    const { userId, userType, orderId } =
      await userUtil.verifyHandleGetChatHistory.validateAsync(data);

    const order = await this.OrdersModel.findByPk(orderId);
    //const roomId = `${Math.min(userId1, userId2)}-${Math.max(userId1, userId2)}room`;
    const roomId = `${Math.min(order.clientId, order.merchantId)}-${Math.max(
      order.clientId,
      order.merchantId
    )}room`;

    let user = {};

    if (!order) throw new NotFoundError('Withdrawal request not found');
    if (userType == 'client') {
      const merchant = await this.UserModel.findByPk(order.merchantId, {
        include: [
          {
            model: this.MerchantProfileModel,
            as: 'MerchantProfile',
            attributes: ['displayName', 'imageUrl'],
          },
        ],
      });

      user = {
        name: merchant.MerchantProfile.displayName,
        imageUrl: merchant.MerchantProfile.imageUrl,
        isOnline: merchant.isOnline,
        id: merchant.id,
      };
    } else {
      const client = await this.UserModel.findByPk(order.clientId);

      user = {
        name: client.firstName + ' ' + client.lastName,
        imageUrl: client.imageUrl,
        isOnline: client.isOnline,
        id: client.id,
      };
    }
    try {
      const getMessagesByRoomResult = await this.getMessagesByRoom(roomId);
      return {
        chat: getMessagesByRoomResult,
        user,
        order: {
          clientId: order.clientId,
          merchantId: order.merchantId,
        },
      };
    } catch (error) {
      throw new SystemError(error.name, error.parent);
    }
  }
  async handleSetMerchantAccountStatus(data) {
    const { userId, accountStatus } =
      await userUtil.verifyHandleSetMerchantAccountStatus.validateAsync(data);
    try {
      const MerchantProfileModelResult =
        await this.MerchantProfileModel.findOne({ where: { userId } });
      console.log(MerchantProfileModelResult);
      MerchantProfileModelResult.update({ accountStatus });
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetProfileInformation(data) {
    const { userId } =
      await userUtil.verifyHandleGetProfileInformation.validateAsync(data);
    try {
      const UserModelResult = await this.UserModel.findByPk(userId);
      const MerchantProfileModelResult =
        await this.MerchantProfileModel.findOne({ where: { userId } });

      if (UserModelResult) {
        const promoSummary = await this.getUserPromoSummary(userId);
        if (promoSummary) {
          UserModelResult.setDataValue(
            'allowedToWithdraw',
            promoSummary.allowedToWithdraw
          );
          UserModelResult.setDataValue(
            'withdrawableBalance',
            promoSummary.withdrawableBalance
          );
          UserModelResult.setDataValue(
            'promoBalance',
            promoSummary.activePromoBalance
          );
          UserModelResult.setDataValue(
            'hasActivePromo',
            promoSummary.hasActivePromo
          );
          UserModelResult.setDataValue(
            'specialWithdrawalOnlyBalance',
            promoSummary.activePromoBalance
          );
        }
      }

      return {
        UserModelResult,
        MerchantProfileModelResult,
      };
    } catch (error) {
      console.log(error);
      //throw new SystemError(error.name, error?.response?.data?.error);
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetMyRangeLimit(data) {
    const { userId } = await userUtil.verifyHandleGetMyRangeLimit.validateAsync(
      data
    );
    try {
      const SettingModelResult = await this.SettingModel.findByPk(1);
      const MerchantProfileModelResult =
        await this.MerchantProfileModel.findOne({
          where: { userId },
        });

      const SettingModelResultTiers = this.safeParse(SettingModelResult.tiers);

      for (let index = 0; index < SettingModelResultTiers.length; index++) {
        const element = SettingModelResultTiers[index];

        if (element.uniqueNumber === MerchantProfileModelResult.accountTier) {
          return { maxAmount: element.maxAmount, minAmount: 1000 }; //element.maxAmount;
        }
      }
    } catch (error) {
      throw new SystemError(error.name, error.parent);
    }
  }

  async handleGetMerchantInformation(data) {
    const { userId, userId2 } =
      await userUtil.verifyHandleGetMerchantInformation.validateAsync(data);
    try {
      const MerchantProfileModelResult =
        await this.MerchantProfileModel.findOne({
          where: { userId: userId2 },
        });
      const MerchantAdsModelResult = await this.MerchantAdsModel.findOne({
        where: { userId: userId2 },
      });

      if (!MerchantProfileModelResult) {
        throw new NotFoundError('Merchant profile not found');
      }
      return {
        ...MerchantProfileModelResult.dataValues,
        ...MerchantAdsModelResult.dataValues,
      };
    } catch (error) {
      console.log(error);
      throw new SystemError(error.name, error.parent);
    }
  }

  /*
  async handleCreateMerchantAds(data) {
    const { minAmount, maxAmount, pricePerThousand, userId } =
      await userUtil.verifyHandleCreateMerchantAds.validateAsync(data);
    const SettingModelResult = await this.SettingModel.findByPk(1);
    const MerchantProfileModelResult = await this.MerchantProfileModel.findOne({
      where: { userId },
    });

    if (minAmount > maxAmount)
      throw new BadRequestError(
        'Minimum amount cannot be greater than maximum amount'
      );
    if (!MerchantProfileModelResult)
      throw new NotFoundError('Merchant profile not found');

    const SettingModelResultTiers =   JSON.parse(SettingModelResult.tiers);

    console.log(SettingModelResultTiers);
    //making sure merchant dont set price above there tier
    for (let index = 0; index < SettingModelResultTiers.length; index++) {
      const element = SettingModelResultTiers[index];

      if (element.uniqueNumber === MerchantProfileModelResult.accountTier) {
        if (maxAmount <= element.maxAmount) {
          break;
        } else {
          throw new ConflictError(
            `You need to upgrade your account. Your account tier allows you to set a maximum amount of ${element.maxAmount}`
          );
        }
      }
    }
    try {
      const MerchantAdsModelResult = await this.MerchantAdsModel.findOne({
        where: { userId },
      });
      if (MerchantAdsModelResult) {
        MerchantAdsModelResult.update({
          minAmount,
          maxAmount,
          pricePerThousand,
        });
      } else {
        await this.MerchantAdsModel.create({
          minAmount,
          maxAmount,
          userId,
          pricePerThousand,
        });
      }
    } catch (error) {
      throw new SystemError(error.name, error.parent);
    }
  }*/
  async handleCreateMerchantAds(data) {
    const { minAmount, maxAmount, pricePerThousand, userId } =
      await userUtil.verifyHandleCreateMerchantAds.validateAsync(data);

    const SettingModelResult = await this.SettingModel.findByPk(1);
    const MerchantProfileModelResult = await this.MerchantProfileModel.findOne({
      where: { userId },
    });

    if (minAmount > maxAmount) {
      throw new BadRequestError(
        'Minimum amount cannot be greater than maximum amount'
      );
    }

    if (!MerchantProfileModelResult) {
      throw new NotFoundError('Merchant profile not found');
    }

    // ✅ Safely parse the tiers using safeParse
    const SettingModelResultTiers = this.safeParse(SettingModelResult.tiers);

    // ✅ Ensure it's an array before continuing
    if (!Array.isArray(SettingModelResultTiers)) {
      console.log('Parsed tiers is not an array:', SettingModelResultTiers);
      console.log(Array.isArray(SettingModelResultTiers));
      throw new SystemError('Parsed tiers is not an array');
    }

    // ✅ Check tier limit
    for (let index = 0; index < SettingModelResultTiers.length; index++) {
      const element = SettingModelResultTiers[index];

      if (element.uniqueNumber === MerchantProfileModelResult.accountTier) {
        if (maxAmount <= element.maxAmount) {
          break;
        } else {
          throw new ConflictError(
            `You need to upgrade your account. Your account tier allows you to set a maximum amount of ${element.maxAmount}`
          );
        }
      }
    }

    try {
      const MerchantAdsModelResult = await this.MerchantAdsModel.findOne({
        where: { userId },
      });

      if (MerchantAdsModelResult) {
        await MerchantAdsModelResult.update({
          minAmount,
          maxAmount,
          pricePerThousand,
        });
      } else {
        await this.MerchantAdsModel.create({
          minAmount,
          maxAmount,
          userId,
          pricePerThousand,
        });
      }
    } catch (error) {
      throw new SystemError(error.name, error.parent);
    }
  }
  /*
  async makeMatch() {
    const setting = await this.SettingModel.findByPk(1);

    const startedAt = setting.matchStartedAt
      ? new Date(setting.matchStartedAt)
      : null;
    const diffMinutes = startedAt
      ? (Date.now() - startedAt) / (1000 * 60)
      : null;

    try {
      // //Check if match process is running
      //  if (setting.isMatchRunning && diffMinutes < 15) return;

      if (setting.isMatchRunning && diffMinutes > 15) {
        await this.SettingModel.update(
          { isMatchRunning: false, matchStartedAt: null },
          { where: { id: 1 } }
        );
        console.log('🧹 Reset stuck match state.');
      }

      setting.isMatchRunning = true;
      setting.matchStartedAt = new Date();

      setting.save();
      let distanceThreshold = setting.distanceThreshold || 10; // Example threshold in kilometers

      // Fetch users
      const users = await this.UserModel.findAll({
        attributes: ['id', 'lat', 'lng'],
        where: { isEmailValid: true },
      });

      // Fetch merchants with active profiles
      const merchants = await this.UserModel.findAll({
        attributes: ['id', 'lat', 'lng'],
        where: {
          isEmailValid: true,
          merchantActivated: true,
        },
        include: [
          {
            model: MerchantProfile,
            as: 'MerchantProfile',
            attributes: ['deliveryRange'], // No extra data needed
            where: { accountStatus: 'active' },
            required: true,
          },
        ],
      });

      const userMatchesMap = new Map();

      // Pre-fetch existing matches in one query to avoid multiple DB calls
      const existingMatches = await this.MymatchModel.findAll({
        where: { userId: users.map((u) => u.id) },
      });

      // Convert fetched data into a map for faster lookup
      const existingMatchesMap = new Map(
        existingMatches.map((match) => [match.userId, match])
      );

      for (const user of users) {
        const userMatches = [];

        for (const merchant of merchants) {
          if (user.id == merchant.id) continue;
          if (!user.lat || !user.lng) continue;
          if (!merchant.lat || !merchant.lng) continue;
          
          
          if (merchant.deliveryRange) {
            distanceThreshold = Math.max(
              merchant.deliveryRange,
              distanceThreshold
            );
          }

          const distance = this.calculateDistance(
            Number(user.lat),
            Number(user.lng),
            Number(merchant.lat),
            Number(merchant.lng)
          );
          console.log(
            Number(user.lat),
            Number(user.lng),
            Number(merchant.lat),
            Number(merchant.lng)
          );

          console.log('distance', distance);
          console.log('distanceThreshold==', distanceThreshold);

          if (distance <= distanceThreshold * 1000) {
            userMatches.push({ merchantId: merchant.id, distance: Math.round(distance / 1000) });
          }
        }

        userMatchesMap.set(user.id, userMatches);
      }

      // Prepare bulk insert/update arrays
      const toInsert = [];
      const toUpdate = [];

      for (const [userId, matches] of userMatchesMap.entries()) {
        const existingMatch = existingMatchesMap.get(userId);

        if (existingMatch) {
          toUpdate.push({ id: existingMatch.id, matches });
        } else {
          toInsert.push({ userId, matches });
        }
      }

      // Perform bulk insert
      if (toInsert.length > 0) {
        await this.MymatchModel.bulkCreate(toInsert);
      }

      // Perform bulk update
      if (toUpdate.length > 0) {
        await Promise.all(
          toUpdate.map((entry) =>
            this.MymatchModel.update(
              { matches: entry.matches },
              { where: { id: entry.id } }
            )
          )
        );
      }

      setting.isMatchRunning = false;
      setting.save();
      console.log('User-Merchant matching completed.');
    } catch (error) {
      console.error('Error during matching:', error);

      setting.isMatchRunning = false;
      setting.save();
      console.log();
      throw new SystemError(error.name, error?.response?.data?.error);
    } finally {
      setting.isMatchRunning = false;
      setting.save();
    }
  }
*/

  async makeMatch() {
    const setting = await this.SettingModel.findByPk(1);
    if (!setting) {
      console.warn('⚠️ Setting record with id 1 not found in makeMatch');
      return;
    }

    const startedAt = setting.matchStartedAt
      ? new Date(setting.matchStartedAt)
      : null;
    const diffMinutes = startedAt
      ? (Date.now() - startedAt) / (1000 * 60)
      : null;

    try {
      // Check if match process is running
      if (setting.isMatchRunning) {
        if (diffMinutes !== null && diffMinutes > 15) {
          await this.SettingModel.update(
            { isMatchRunning: false, matchStartedAt: null },
            { where: { id: 1 } }
          );
          console.log('🧹 Reset stuck match state.');
        } else {
          console.log('⏳ Match process is already running, skipping overlapping execution.');
          return;
        }
      }

      setting.isMatchRunning = true;
      setting.matchStartedAt = new Date();
      await setting.save();

      let distanceThreshold = setting.distanceThreshold || 10; //km

      // Fetch users
      const users = await this.UserModel.findAll({
        attributes: [
          'id',
          'lat',
          'lng',
          'firstName',
          'lastName',
          'isEmailValid',
        ],
        where: { isEmailValid: true },
      });
      console.log(`👥 Total users fetched: ${users.length}`);

      // Fetch merchants with active profiles
      const merchants = await this.UserModel.findAll({
        attributes: [
          'id',
          'lat',
          'lng',
          'firstName',
          'lastName',
          'isEmailValid',
          'merchantActivated',
        ],
        where: {
          isEmailValid: true,
          merchantActivated: true,
        },
        include: [
          {
            model: MerchantProfile,
            as: 'MerchantProfile',
            attributes: ['deliveryRange'],
            where: { accountStatus: 'active' },
            required: true,
          },
        ],
      });

      const userMatchesMap = new Map();

      // Pre-fetch existing matches
      const existingMatches = await this.MymatchModel.findAll({
        where: { userId: users.map((u) => u.id) },
      });
      console.log(`📊 Existing matches in DB: ${existingMatches.length}`);

      const existingMatchesMap = new Map(
        existingMatches.map((match) => [match.userId, match])
      );

      // Process each user
      for (const user of users) {
        console.log(
          `\n🔍 Processing CLIENT ID: ${user.id} (${user.firstName} ${user.lastName})`
        );
        console.log(`  📍 CLIENT location: Lat=${user.lat}, Lng=${user.lng}`);
        console.log(`  ✅ isEmailValid: ${user.isEmailValid}`);

        const userMatches = [];
        let skippedReasons = {
          sameUser: 0,
          noUserLocation: 0,
          noMerchantLocation: 0,
          outOfRange: 0,
        };

        // Check if user has valid location
        if (!user.lat || !user.lng) {
          console.log(`  ⚠️ USER SKIPPED: Missing location coordinates`);
          userMatchesMap.set(user.id, userMatches);
          continue;
        }

        for (const merchant of merchants) {
          // Skip if same user
          if (user.id == merchant.id) {
            skippedReasons.sameUser++;
            continue;
          }

          console.log(
            `  📍 MERCHANT location: Lat=${merchant.lat}, Lng=${merchant.lng}`
          );

          // Skip if merchant has no location
          if (!merchant.lat || !merchant.lng) {
            console.log(
              `    ⚠️ Merchant ${merchant.id} skipped: Missing location`
            );
            skippedReasons.noMerchantLocation++;
            continue;
          }

          // Determine distance threshold for this merchant
          const currentThreshold = merchant.MerchantProfile?.deliveryRange
            ? Math.max(
              merchant.MerchantProfile.deliveryRange,
              distanceThreshold
            )
            : distanceThreshold;

          const distance = this.calculateDistance(
            Number(user.lat),
            Number(user.lng),
            Number(merchant.lat),
            Number(merchant.lng)
          );

          console.log(
            '=========================================================================================='
          );
          console.log(
            '====                                                                                 ===='
          );
          console.log(
            '====                                                                                 ===='
          );
          console.log(
            `    🏪 Merchant ${merchant.id} (${merchant.firstName} ${merchant.lastName}):`
          );
          console.log(
            `       📍 Location: Lat=${merchant.lat}, Lng=${merchant.lng}`
          );
          console.log(`       📏 Distance: ${distance.toFixed(2)} km`);
          console.log(`       🎯 Threshold: ${currentThreshold} km`);
          console.log(
            `       ${distance <= currentThreshold ? '✅ MATCHED' : '❌ OUT OF RANGE'
            }`
          );

          console.log(
            '====                                                                                 ===='
          );
          console.log(
            '====                                                                                 ===='
          );
          console.log(
            '=========================================================================================='
          );

          const currentThresholdMeters = currentThreshold * 1000;
          if (distance <= currentThresholdMeters) {
            userMatches.push({
              merchantId: merchant.id,
              distance: Math.round(distance / 1000),
            });
          } else {
            skippedReasons.outOfRange++;
          }
        }

        userMatchesMap.set(user.id, userMatches);

        console.log(`  📊 Summary for User ${user.id}:`);
        console.log(`     ✅ Matched merchants: ${userMatches.length}`);
        console.log(`     ⏭️ Skipped - Same user: ${skippedReasons.sameUser}`);
        console.log(
          `     ⏭️ Skipped - No merchant location: ${skippedReasons.noMerchantLocation}`
        );
        console.log(
          `     ⏭️ Skipped - Out of range: ${skippedReasons.outOfRange}`
        );

        if (userMatches.length > 0) {
          console.log(
            `     🎯 Matched merchant IDs: ${userMatches
              .map((m) => m.merchantId)
              .join(', ')}`
          );
        } else {
          console.log(`     ⚠️ NO MATCHES FOUND FOR THIS USER`);
        }
      }

      // Prepare bulk insert/update arrays
      const toInsert = [];
      const toUpdate = [];

      for (const [userId, matches] of userMatchesMap.entries()) {
        const existingMatch = existingMatchesMap.get(userId);

        if (existingMatch) {
          toUpdate.push({ id: existingMatch.id, matches });
        } else {
          toInsert.push({ userId, matches });
        }
      }

      console.log(`\n💾 Database Operations:`);
      console.log(`   ➕ New matches to insert: ${toInsert.length}`);
      console.log(`   🔄 Existing matches to update: ${toUpdate.length}`);

      // Perform bulk insert
      if (toInsert.length > 0) {
        await this.MymatchModel.bulkCreate(toInsert);
        console.log(`   ✅ Inserted ${toInsert.length} new matches`);
      }

      // Perform bulk update in sequence to avoid pool exhaustion
      if (toUpdate.length > 0) {
        for (const entry of toUpdate) {
          await this.MymatchModel.update(
            { matches: entry.matches },
            { where: { id: entry.id } }
          );
        }
        console.log(`   ✅ Updated ${toUpdate.length} existing matches`);
      }

      setting.isMatchRunning = false;
      await setting.save();
      console.log('\n✅ User-Merchant matching completed successfully.');
    } catch (error) {
      console.error('❌ Error during matching:', error);
      try {
        setting.isMatchRunning = false;
        await setting.save();
      } catch (saveErr) {
        console.error('Failed to reset isMatchRunning:', saveErr.message);
      }
      throw new SystemError(error.name, error?.response?.data?.error || error?.message);
    } finally {
      try {
        setting.isMatchRunning = false;
        await setting.save();
      } catch (saveErr) {
        // ignore
      }
    }
  }
  calculateDistance(lat1, lng1, lat2, lng2) {
    const toRadians = (degree) => (degree * Math.PI) / 180;
    const dLat = toRadians(lat2 - lat1);
    const dLng = toRadians(lng2 - lng1);

    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) ** 2;

    const EARTH_RADIUS_METERS = 6371000; // Earth's radius in meters

    const value =
      EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(value);
  }

  async getActiveGateway() {
    const Setting = await this.SettingModel.findByPk(1);
    return Setting.activeGateway;
  }

  async getMessagesByRoom(roomId) {
    return await this.ChatModel.findAll({
      where: { roomId },
      order: [['createdAt', 'ASC']],
    });
  }

  async saveMessage(userId1, userId2, roomId, messageType, content) {
    return await this.ChatModel.create({
      userId1,
      userId2,
      roomId,
      messageType,
      message: content,
    });
  }
  async markMessageAsDelivered(messageId) {
    try {
      const message = await this.ChatModel.findByPk(messageId);
      if (message && message.messageStatus === 'sent') {
        message.messageStatus = 'delivered';
        message.deliveredAt = new Date();
        await message.save();
        return message;
      }
      return message;
    } catch (error) {
      console.error('Error marking message as delivered:', error);
      throw error;
    }
  }

  async markMessagesAsDelivered(roomId, userId) {
    try {
      await this.ChatModel.update(
        {
          messageStatus: 'delivered',
          deliveredAt: new Date(),
        },
        {
          where: {
            roomId: roomId,
            userId1: { [Op.ne]: userId }, // Messages not sent by this user
            messageStatus: 'sent',
          },
        }
      );
    } catch (error) {
      console.error('Error marking messages as delivered:', error);
      throw error;
    }
  }

  // Mark all delivered messages from other users as read for a specific user
  async markMessagesAsRead(roomId, userId) {
    try {
      const updatedMessages = await Chat.update(
        {
          messageStatus: 'read',
          readAt: new Date(),
        },
        {
          where: {
            roomId: roomId,
            userId1: { [Op.ne]: userId }, // Messages not sent by this user
            messageStatus: ['delivered', 'sent'],
          },
          returning: true, // Return updated records
        }
      );
      return updatedMessages;
    } catch (error) {
      console.error('Error marking messages as read:', error);
      throw error;
    }
  }

  async updateTransactionSaveHaven(sessionIdVirtualAcct) {
    const TransactionModelResult = await this.TransactionModel.findOne({
      sessionIdVirtualAcct,
    });
    if (!this.gateway) {
      await this.loadGateWay();
    }

    if (TransactionModelResult) {
      /*
      const transactionStatus =
        await this.gateway.getVirtualAccountTransferStatus(
          sessionIdVirtualAcct
        );*/
    }
  }
  async updateOrder(orderId, data) {
    try {
      const orderResult = await this.OrdersModel.findByPk(orderId);
      if (!orderResult) return;
      //orderResult.update(data);
    } catch (error) {
      throw new SystemError(error.name, error.parent);
    }
  }
  clientTransactionUpdateSocket(roomId, data) {
    const io = getSocketInstance();
    io.to(roomId).emit('transactionUpdate', {
      data,
    });
  }
  clientTransactionUpdatePushNofication(fcmToken, data) {
    this.sendToDevice(fcmToken, data);
  }
  async getOrCreateRoom(userId, merchantId) {
    let room = await this.ChatModel.findOne({ where: { userId, merchantId } });
    if (!room) {
      room = await this.ChatModel.create({ userId, merchantId });
    }
    return room;
  }

  async getQRCodeHash(clientId, merchantId, passwordHash, orderId) {
    //passwordHash for the user;
    /*  const convertToHash =
      clientId + merchantId + passwordHash + serverConfig.GET_QR_CODE_HASH;
*/
    const convertToHash = this.rawOrderHash(
      clientId,
      merchantId,
      passwordHash,
      orderId
    );

    let myHash;

    try {
      myHash = await bcrypt.hash(
        convertToHash,
        Number(serverConfig.SALT_ROUNDS)
      );
    } catch (error) {
      console.log(error);
      throw new SystemError(error);
    }
    return myHash;
  }
  async getUserDetails(userId) {
    return await this.UserModel.findOne({ where: { id: userId } });
  }

  async howmanyActiveOrder(userId) {
    try {
      const orderCount = await this.OrdersModel.count({
        where: {
          merchantId: userId,
          orderStatus: 'inProgress',
        },
      });
      return orderCount;
    } catch (error) {
      console.error('Error fetching active orders:', error);
      throw error; // Re-throw the error after logging it
    }
  }

  async generateRandomPassword(length = 12) {
    const charset =
      'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*()_-+=';
    let password = '';

    for (let i = 0; i < length; i++) {
      const randomIndex = Math.floor(Math.random() * charset.length);
      password += charset.charAt(randomIndex);
    }

    return password;
  }
  async getRouteSummary(fromLat, fromLng, toLat, toLng) {
    try {
      const response = await axios.post(
        serverConfig.GEO_BASE_URL,
        {
          coordinates: [
            [fromLat, fromLng],
            [toLat, toLng],
          ],
          //radiuses: [1000, 1000],
        },
        {
          headers: {
            Authorization: serverConfig.GEO_API_KEY,
            'Content-Type': 'application/json',
          },
        }
      );
      // console.log(response.data);
      if (response.data && response.data.routes.length > 0) {
        const route = response.data.routes[0]; // Get the first route
        const details = {
          distance: route.summary.distance, // Distance in meters
          duration: route.summary.duration, // Duration in seconds
          waypoints: route.geometry, // Encoded polyline for route geometry
          bbox: route.bbox, // Bounding box of the route
        };
        console.log('Route details:', details);
      } else {
        throw new Error('No route found.');
      }
    } catch (error) {
      console.error('Error calculating route:', error.message);
      throw error;
    }
  }
  async updateWallet(userId, amount) {
    const t = await db.sequelize.transaction();

    try {
      // Lock the row to avoid race conditions
      const user = await this.UserModel.findByPk(userId, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      if (!user) {
        throw new Error('User not found');
      }

      // Initialize or sanitize walletBalance
      let wallet = user.walletBalance;

      if (typeof wallet === 'string') {
        try {
          wallet = JSON.parse(wallet);
        } catch (e) {
          console.warn('Invalid JSON wallet:', wallet);
          wallet = null;
        }
      }

      // If wallet is still null or not an object, default it
      if (!wallet || typeof wallet !== 'object') {
        console.log('Setting default wallet');
        wallet = { previous: 0, current: 0 };
      }

      // Defensive fallback in case of invalid structure
      const previous = parseFloat(wallet.current ?? wallet.previous ?? 0);
      const newCurrent = previous + parseFloat(amount);

      const updatedWallet = {
        previous,
        current: newCurrent,
      };

      await user.update({ walletBalance: updatedWallet }, { transaction: t });
      await t.commit();

      return updatedWallet;
    } catch (err) {
      await t.rollback();
      console.error('Failed to update wallet:', err);
      throw err;
    }
  }

  async updateAdminWallet(userId, amount) {
    const t = await db.sequelize.transaction();

    try {
      // Lock row FOR UPDATE to avoid race conditions
      const setting = await this.SettingModel.findByPk(userId, {
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      if (!setting) {
        throw new Error('Admin not found');
      }

      // Handle possible stringified JSON
      let wallet = setting.walletBalance;
      if (typeof wallet === 'string') {
        wallet = JSON.parse(wallet);
      }

      wallet.previous = wallet.current || 0;
      wallet.current = parseFloat(wallet.previous) + parseFloat(amount);

      // Save the updated JSON
      await setting.update({ walletBalance: wallet }, { transaction: t });

      await t.commit();
      return wallet;
    } catch (error) {
      await t.rollback();
      console.error('Error updating admin wallet:', error);
      throw error;
    }
  }
  /*
  async getdeliveryAmountSummary(
    merchantads,
    amount,
    serviceCharge,
    gatewayService
  ) {
    // Sort all arrays by the amount in ascending order
    merchantads.sort((a, b) => a.amount - b.amount);
    serviceCharge.sort((a, b) => a.amount - b.amount);
    gatewayService.sort((a, b) => a.amount - b.amount);

    let closestMerchantAmount = null;
    let closestServiceCharge = null;
    let closestGatewayCharge = null;

    // Find the closest merchant amount that is less than or equal to the provided amount
    for (let i = 0; i < merchantads.length; i++) {
      if (merchantads[i].amount <= amount) {
        closestMerchantAmount = merchantads[i];
      } else {
        break;
      }
    }

    // Find the closest service charge that is less than or equal to the provided amount
    for (let i = 0; i < serviceCharge.length; i++) {
      if (serviceCharge[i].amount <= amount) {
        closestServiceCharge = serviceCharge[i];
      } else {
        break;
      }
    }

    // Find the closest gateway charge that is less than or equal to the provided amount
    for (let i = 0; i < gatewayService.length; i++) {
      if (gatewayService[i].amount <= amount) {
        closestGatewayCharge = gatewayService[i];
      } else {
        break;
      }
    }

    // If valid closest amounts are found, calculate and return the summary
    if (closestMerchantAmount && closestServiceCharge && closestGatewayCharge) {
      const totalAmountToPay =
        Number(amount) +
        Number(closestMerchantAmount.charge) +
        Number(closestServiceCharge.charge) +
        Number(closestGatewayCharge.charge);

      return {
        totalAmount: totalAmountToPay, // Total amount to be paid
        merchantCharge: closestMerchantAmount.charge, // Merchant charge
        serviceCharge: closestServiceCharge.charge, // Service charge
        gatewayCharge: closestGatewayCharge.charge, // Gateway charge
        amountOrder: Number(amount), // Amount to be ordered
      };
    } else {
      throw new Error('No valid charge found for the given amount');
    }
  }
  */

  async getdeliveryAmountSummary(
    merchantads,
    amount,
    serviceCharge,
    gatewayService
  ) {
    console.log('merchantads');
    console.log(merchantads);
    console.log('merchantads');

    console.log('gatewayService');
    console.log(gatewayService);
    console.log('gatewayService');

    serviceCharge = await this.safeParse(serviceCharge);
    gatewayService = await this.safeParse(gatewayService);
    merchantads = await this.safeParse(merchantads);

    // Sort all arrays by amount ascending
    merchantads.sort((a, b) => a.amount - b.amount);
    serviceCharge.sort((a, b) => a.amount - b.amount);
    gatewayService.sort((a, b) => a.amount - b.amount);

    // Helper: find closest tier <= amount, fallback to lowest tier above amount
    const findClosestTier = (tiers, amount, label) => {
      let closest = null;

      // First pass: find highest tier that is <= amount
      for (let i = 0; i < tiers.length; i++) {
        if (tiers[i].amount <= amount) {
          closest = tiers[i];
        } else {
          break;
        }
      }

      // Fallback: no tier was <= amount, use the lowest available tier
      if (!closest) {
        closest = tiers[0] ?? null;
        console.warn(
          `[getdeliveryAmountSummary] No ${label} tier found for amount ${amount}, falling back to lowest tier:`,
          closest
        );
      }

      return closest;
    };

    const closestMerchantAmount = findClosestTier(
      merchantads,
      amount,
      'merchantads'
    );
    const closestServiceCharge = findClosestTier(
      serviceCharge,
      amount,
      'serviceCharge'
    );
    const closestGatewayCharge = findClosestTier(
      gatewayService,
      amount,
      'gatewayService'
    );

    console.log('[getdeliveryAmountSummary] CLOSEST TIERS', {
      closestMerchantAmount,
      closestServiceCharge,
      closestGatewayCharge,
    });

    if (closestMerchantAmount && closestServiceCharge && closestGatewayCharge) {
      const totalAmountToPay =
        Number(amount) +
        Number(closestMerchantAmount.charge) +
        Number(closestServiceCharge.charge) +
        Number(closestGatewayCharge.charge);

      const result = {
        totalAmount: totalAmountToPay,
        merchantCharge: closestMerchantAmount.charge,
        serviceCharge: closestServiceCharge.charge,
        gatewayCharge: closestGatewayCharge.charge,
        amountOrder: Number(amount),
      };

      console.log('[getdeliveryAmountSummary] RESULT', result);
      return result;
    } else {
      // This should only happen if one of the tier arrays is completely empty
      console.error('[getdeliveryAmountSummary] Missing tiers entirely', {
        closestMerchantAmount,
        closestServiceCharge,
        closestGatewayCharge,
      });
      throw new Error(
        'No valid charge found for the given amount — one or more tier lists may be empty'
      );
    }
  }

  async getAmountOrderFromTotal(
    totalAmount,
    merchantads,
    serviceCharge,
    gatewayService
  ) {
    // Sort all arrays by amount
    merchantads.sort((a, b) => a.amount - b.amount);
    serviceCharge.sort((a, b) => a.amount - b.amount);
    gatewayService.sort((a, b) => a.amount - b.amount);

    // Try possible amountOrder values and find the one that results in the given totalAmount
    for (let amount = 1; amount <= totalAmount; amount++) {
      let closestMerchant = null;
      let closestService = null;
      let closestGateway = null;

      for (let i = 0; i < merchantads.length; i++) {
        if (merchantads[i].amount <= amount) {
          closestMerchant = merchantads[i];
        } else {
          break;
        }
      }

      for (let i = 0; i < serviceCharge.length; i++) {
        if (serviceCharge[i].amount <= amount) {
          closestService = serviceCharge[i];
        } else {
          break;
        }
      }

      for (let i = 0; i < gatewayService.length; i++) {
        if (gatewayService[i].amount <= amount) {
          closestGateway = gatewayService[i];
        } else {
          break;
        }
      }

      if (closestMerchant && closestService && closestGateway) {
        const computedTotal =
          amount +
          closestMerchant.charge +
          closestService.charge +
          closestGateway.charge;

        if (computedTotal === totalAmount) {
          return {
            amountOrder: amount,
            merchantCharge: closestMerchant.charge,
            serviceCharge: closestService.charge,
            gatewayCharge: closestGateway.charge,
            totalAmount: computedTotal,
          };
        }
      }
    }

    // If no match found
    throw new Error('No matching amountOrder found for the given totalAmount');
  }

  async writeToDirect() {
    try {
      const filePath = path.join(process.cwd(), 'data', 'data.json');
      if (!fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, JSON.stringify([], null, 2));
      }

      let existingData = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      const updatedData = [...existingData, ...newData];
      fs.writeFileSync(filePath, JSON.stringify(updatedData, null, 2));
    } catch (error) {
      console.log(error);
    }
  }

  async sendEmailCredential(emailAddress, password, firstName) {
    try {
      try {
        await mailService.sendMail({
          to: emailAddress,
          subject: 'login credential',
          templateName: 'sendAdminCredential',
          variables: {
            admin_email: emailAddress,
            admin_password: password,
            admin_name: firstName,
            // admin_link: serverConfig.CLIENT_URL,
          },
        });
      } catch (error) {
        console.log(error);
      }
    } catch (error) {
      console.log(error);
    }
  }

  async sendEmailMerchantAccountActivated(userName, emailAddress) {
    try {
      try {
        await mailService.sendMail({
          to: emailAddress,
          subject: 'Merchant account activated',
          templateName: 'sendEmailMerchantAccountActivated',
          variables: {
            userName: userName,
            // admin_link: serverConfig.CLIENT_URL,
          },
        });
      } catch (error) {
        console.log(error);
      }
    } catch (error) {
      console.log(error);
    }
  }
  convertToJson = (data) => {
    try {
      if (typeof data === 'string') {
        return JSON.parse(data);
      } else if (typeof data === 'object') {
        return data;
      }
    } catch (error) {
      console.error('Error converting to JSON:', error);
    }
  };

  async updateClientWallet(userId, amount, transaction) {
    const tx = transaction || (await db.sequelize.transaction());
    const externalTx = !!transaction;

    try {
      // 1. Log the transaction
      const trx = await this.TransactionModel.create(
        {
          userId,
          amount,
          transactionId: authService.generateOrderId('NG_TX', 10),
          transactionType: 'fundWallet',
          paymentStatus: 'successful',
          transactionFrom: 'wallet',
        },
        { transaction: tx }
      );

      // 2. Lock the user row FOR UPDATE
      const user = await this.UserModel.findByPk(userId, {
        transaction: tx,
        lock: tx.LOCK.UPDATE,
      });
      if (!user) {
        throw new NotFoundError('User not found');
      }

      // 3. Parse wallet balance
      let walletBalance = this.convertToJson(user.walletBalance) || {
        previous: 0,
        current: 0,
      };

      // 4. Update balance
      walletBalance.previous = walletBalance.current;
      walletBalance.current += parseFloat(amount);

      // 5. Persist using Model.update (guarantees SQL execution)
      await this.UserModel.update(
        { walletBalance },
        { where: { id: userId }, transaction: tx }
      );

      // 7. Commit
      if (!externalTx) {
        await tx.commit();
      }
    } catch (error) {
      console.error(`[Wallet Update] ERROR:`, error);
      if (!externalTx) {
        await tx.rollback();
      }
      throw error;
    }
  }

  async refundOrderTransaction(OrdersModelResult, orderStatus, reason = '') {
    const transaction = await db.sequelize.transaction();

    try {
      // ✅ Atomic guard — only succeeds if status is still cancellable
      // If two requests come in simultaneously, only ONE will get affectedRows = 1
      const [affectedRows] = await this.OrdersModel.update(
        {
          orderStatus,
          reason,
          moneyStatus: 'refund',
        },
        {
          where: {
            id: OrdersModelResult.id,
            orderStatus: ['pending', 'inProgress'], // only update if still active
            moneyStatus: { [Op.ne]: 'refund' }, // not already refunded
          },
          transaction,
        }
      );

      // If nothing was updated, another request already processed this
      if (affectedRows === 0) {
        await transaction.rollback();
        throw new ConflictError(
          'Order has already been cancelled or refunded.'
        );
      }

      // Safe to refund now — we're the only request that got past the guard
      await this.updateClientWallet(
        OrdersModelResult.clientId,
        OrdersModelResult.totalAmount,
        transaction
      );

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }
  rawOrderHash(clientId, merchantId, userPassword, orderId) {
    const unConvertedHash =
      clientId +
      merchantId +
      userPassword +
      orderId +
      serverConfig.GET_QR_CODE_HASH;

    return unConvertedHash;
  }

  async startTestPush() {
    /*
    const sendTestNotification = async () => {
      try {
        console.log(`Starting test push notifications for user ID: ${userId}`);
        console.log(`Starting test push notifications for user ID: ${userId}`);
        console.log(`Starting test push notifications for user ID: ${userId}`);

        console.log(`Starting test push notifications for user ID: ${userId}`);
        // Get user info (adjust to your ORM or DB logic)
        const user = await User.findByPk(userId);
        if (!user || !user.fcmToken) {
          console.log(`User with ID ${userId} not found or missing FCM token.`);
          return;
        }

        console.log(`User found: ${userId}, FCM Token: ${user.fcmToken}`);
        // Send notification
        await this.sendToDevice(
          user.fcmToken,
          {
            title: '🔁 Test Notification',
            body: 'This is a recurring test push notification.',
          },
          {
            type: 'TEST_NOTIFICATION',
            timestamp: Date.now(),
          }
        );

        console.log(`Test notification  to user ${userId}`);
      } catch (err) {
        console.error('Error sending test push:', err.message);
        console.error('Error sending test push:', err.message);
        console.error('Error sending test push:', err.message);
        console.error('Error sending test push:', err.message);
        console.error('Error sending test push:', err.message);
        console.error('Error sending test push:', err.message);
      }
    };

    // Call immediately and then every 19 seconds
    sendTestNotification(); // First call
    setInterval(sendTestNotification, 19000); // Every 19s
    */
  }

  // ═══════════════════════════════════════════════════════════════════════
  // ░░░ SPECIAL WITHDRAWAL SERVICE METHODS ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░
  // ═══════════════════════════════════════════════════════════════════════

  // ─── Admin: Global Settings ────────────────────────────────────────

  async handleGetSpecialWithdrawalSettings() {
    try {
      const setting = await this.SettingModel.findByPk(1, {
        attributes: [
          'specialWithdrawalEnabled',
          'defaultTransportationPricePerMeter',
          'specialWithdrawalCompanyChargePercentage',
          'specialWithdrawalChargeBearer',
          'specialWithdrawalDefaultCurrency',
        ],
      });
      if (!setting) throw new NotFoundError('Settings not found');
      return setting;
    } catch (error) {
      if (error.name === 'NotFoundError') throw error;
      throw new SystemError(error.name, error.message);
    }
  }

  async handleGetSpecialChargeDetails(data = {}) {
    try {
      const validated =
        await userUtil.verifyHandleGetSpecialChargeDetails.validateAsync(data);
      const { amount } = validated;

      const setting = await this.SettingModel.findByPk(1, {
        attributes: [
          'specialWithdrawalEnabled',
          'specialWithdrawalCompanyChargePercentage',
          'specialWithdrawalChargeBearer',
          'specialWithdrawalDefaultCurrency',
        ],
      });
      if (!setting) throw new NotFoundError('Settings not found');

      const chargeBearer = setting.specialWithdrawalChargeBearer;
      const companyChargePercentage =
        setting.specialWithdrawalCompanyChargePercentage;
      const currency = setting.specialWithdrawalDefaultCurrency || 'NGN';
      const specialWithdrawalEnabled = setting.specialWithdrawalEnabled;

      const response = {
        chargeBearer,
        companyChargePercentage,
        currency,
        specialWithdrawalEnabled,
      };

      if (amount !== undefined && amount !== null) {
        const parsedAmount = Number(amount);
        const companyPercentage = companyChargePercentage / 100;
        const calculatedCharge = Math.round(parsedAmount * companyPercentage);

        let customerChargeAmount = 0;
        let merchantChargeAmount = 0;

        switch (chargeBearer) {
          case 'Customer':
            customerChargeAmount = calculatedCharge;
            merchantChargeAmount = 0;
            break;
          case 'Merchant':
            customerChargeAmount = 0;
            merchantChargeAmount = calculatedCharge;
            break;
          case 'Both':
            customerChargeAmount = calculatedCharge;
            merchantChargeAmount = calculatedCharge;
            break;
          default:
            customerChargeAmount = calculatedCharge;
            merchantChargeAmount = 0;
        }

        response.calculation = {
          amount: parsedAmount,
          customerChargeAmount,
          merchantChargeAmount,
          totalCompanyChargeAmount: customerChargeAmount + merchantChargeAmount,
        };
      }

      return response;
    } catch (error) {
      if (error.name === 'NotFoundError' || error.name === 'BadRequestError') {
        throw error;
      }
      throw new SystemError(error.name, error.message);
    }
  }

  async handleGetTransportationChargePerMeter(data = {}) {
    try {
      const validated =
        await userUtil.verifyHandleGetTransportationChargePerMeter.validateAsync(
          data
        );
      const dist = validated.distanceInMeters ?? validated.distance;

      const setting = await this.SettingModel.findByPk(1, {
        attributes: [
          'specialWithdrawalEnabled',
          'defaultTransportationPricePerMeter',
          'specialWithdrawalDefaultCurrency',
        ],
      });
      if (!setting) throw new NotFoundError('Settings not found');

      const pricePerMeter = setting.defaultTransportationPricePerMeter;
      const currency = setting.specialWithdrawalDefaultCurrency || 'NGN';
      const specialWithdrawalEnabled = setting.specialWithdrawalEnabled;

      const response = {
        pricePerMeter,
        unit: 'meter',
        currency,
        specialWithdrawalEnabled,
      };

      if (dist !== undefined && dist !== null) {
        const parsedDistance = Number(dist);
        response.calculation = {
          distanceInMeters: parsedDistance,
          estimatedTransportationCharge: Math.round(
            parsedDistance * pricePerMeter
          ),
        };
      }

      return response;
    } catch (error) {
      if (error.name === 'NotFoundError' || error.name === 'BadRequestError') {
        throw error;
      }
      throw new SystemError(error.name, error.message);
    }
  }

  async handleUpdateSpecialWithdrawalSettings(data) {
    try {
      await userUtil.verifyHandleUpdateSpecialWithdrawalSettings.validateAsync(
        data
      );
      const { userId, ...updateFields } = data;

      const setting = await this.SettingModel.findByPk(1);
      if (!setting) throw new NotFoundError('Settings not found');

      await setting.update(updateFields);
      return setting;
    } catch (error) {
      if (error.name === 'NotFoundError') throw error;
      throw new SystemError(error.name, error.message);
    }
  }

  // ─── Admin: Denomination CRUD ──────────────────────────────────────

  async handleCreateDenomination(data) {
    try {
      const validated =
        await userUtil.verifyHandleCreateDenomination.validateAsync(data);
      const { userId, ...denominationData } = validated;

      // Check for duplicate value+currency
      const existing = await this.SpecialWithdrawalDenominationModel.findOne({
        where: {
          value: denominationData.value,
          currency: denominationData.currency || 'NGN',
          isDeleted: false,
        },
      });
      if (existing) {
        throw new ConflictError(
          `Denomination ${denominationData.value} ${denominationData.currency || 'NGN'
          } already exists`
        );
      }

      const denomination = await this.SpecialWithdrawalDenominationModel.create(
        denominationData
      );
      return denomination;
    } catch (error) {
      if (error.name === 'ConflictError') throw error;
      throw new SystemError(error.name, error.message);
    }
  }

  async handleUpdateDenomination(data) {
    try {
      const validated =
        await userUtil.verifyHandleUpdateDenomination.validateAsync(data);
      const { userId, denominationId, ...updateFields } = validated;

      const denomination =
        await this.SpecialWithdrawalDenominationModel.findByPk(denominationId);
      if (!denomination || denomination.isDeleted) {
        throw new NotFoundError('Denomination not found');
      }

      await denomination.update(updateFields);
      return denomination;
    } catch (error) {
      if (error.name === 'NotFoundError') throw error;
      throw new SystemError(error.name, error.message);
    }
  }

  async handleDeleteDenomination(data) {
    try {
      const validated =
        await userUtil.verifyHandleDeleteDenomination.validateAsync(data);
      const { denominationId } = validated;

      const denomination =
        await this.SpecialWithdrawalDenominationModel.findByPk(denominationId);
      if (!denomination || denomination.isDeleted) {
        throw new NotFoundError('Denomination not found');
      }

      await denomination.update({ isDeleted: true });
      return { message: 'Denomination deleted successfully' };
    } catch (error) {
      if (error.name === 'NotFoundError') throw error;
      throw new SystemError(error.name, error.message);
    }
  }

  async handleGetDenominations(includeAll = false) {
    try {
      const where = { isDeleted: false };
      if (!includeAll) {
        where.isEnabled = true;
      }
      const denominations =
        await this.SpecialWithdrawalDenominationModel.findAll({
          where,
          order: [['value', 'ASC']],
        });
      return denominations;
    } catch (error) {
      throw new SystemError(error.name, error.message);
    }
  }

  // ─── Merchant: Special Withdrawal Profile ──────────────────────────

  async handleGetMerchantSpecialWithdrawalProfile(data) {
    try {
      const { userId } = data;

      let profile = await this.MerchantSpecialWithdrawalProfileModel.findOne({
        where: { merchantId: userId, isDeleted: false },
      });

      if (!profile) {
        // Auto-create profile for the merchant
        profile = await this.MerchantSpecialWithdrawalProfileModel.create({
          merchantId: userId,
        });
      }

      // Also fetch configured charges
      const charges = await this.MerchantDenominationChargeModel.findAll({
        where: { merchantId: userId, isDeleted: false },
        include: [
          {
            model: this.SpecialWithdrawalDenominationModel,
            as: 'Denomination',
            attributes: ['id', 'value', 'currency', 'isEnabled'],
          },
        ],
      });

      return { profile, charges };
    } catch (error) {
      throw new SystemError(error.name, error.message);
    }
  }

  async handleUpdateMerchantSpecialWithdrawalProfile(data) {
    try {
      const validated =
        await userUtil.verifyHandleUpdateMerchantSWProfile.validateAsync(data);
      const { userId, ...updateFields } = validated;

      let profile = await this.MerchantSpecialWithdrawalProfileModel.findOne({
        where: { merchantId: userId, isDeleted: false },
      });

      if (!profile) {
        profile = await this.MerchantSpecialWithdrawalProfileModel.create({
          merchantId: userId,
          ...updateFields,
        });
      } else {
        await profile.update(updateFields);
      }

      return profile;
    } catch (error) {
      throw new SystemError(error.name, error.message);
    }
  }

  // ─── Merchant: Denomination Charges ────────────────────────────────

  async handleGetMerchantDenominationCharges(data) {
    try {
      const { userId } = data;
      const charges = await this.MerchantDenominationChargeModel.findAll({
        where: { merchantId: userId, isDeleted: false },
        include: [
          {
            model: this.SpecialWithdrawalDenominationModel,
            as: 'Denomination',
            attributes: ['id', 'value', 'currency', 'isEnabled'],
          },
        ],
        order: [
          [
            {
              model: this.SpecialWithdrawalDenominationModel,
              as: 'Denomination',
            },
            'value',
            'ASC',
          ],
        ],
      });
      return charges;
    } catch (error) {
      throw new SystemError(error.name, error.message);
    }
  }

  async handleUpdateMerchantDenominationCharges(data) {
    try {
      const validated =
        await userUtil.verifyHandleUpdateMerchantDenominationCharges.validateAsync(
          data
        );
      const { userId, charges } = validated;

      const results = [];
      for (const item of charges) {
        // Verify denomination exists
        const denom = await this.SpecialWithdrawalDenominationModel.findByPk(
          item.denominationId
        );
        if (!denom || denom.isDeleted) {
          throw new NotFoundError(
            `Denomination with ID ${item.denominationId} not found`
          );
        }

        if (item.amountPerBundle % denom.value !== 0) {
          throw new BadRequestError(
            `Amount per bundle (₦${item.amountPerBundle}) must be a multiple of denomination ₦${denom.value}`
          );
        }

        // Upsert the charge & amountPerBundle
        const [chargeRecord, created] =
          await this.MerchantDenominationChargeModel.findOrCreate({
            where: {
              merchantId: userId,
              denominationId: item.denominationId,
            },
            defaults: {
              merchantId: userId,
              denominationId: item.denominationId,
              charge: item.charge,
              amountPerBundle: item.amountPerBundle,
            },
          });

        if (!created) {
          await chargeRecord.update({
            charge: item.charge,
            amountPerBundle: item.amountPerBundle,
            isDeleted: false,
          });
        }

        results.push(chargeRecord);
      }

      return results;
    } catch (error) {
      if (error.name === 'NotFoundError' || error.name === 'BadRequestError') {
        throw error;
      }
      throw new SystemError(error.name, error.message);
    }
  }

  // ─── Admin: Merchant SW Status ─────────────────────────────────────

  async handleAdminUpdateMerchantSWStatus(data) {
    try {
      const validated =
        await userUtil.verifyHandleAdminUpdateMerchantSWStatus.validateAsync(
          data
        );
      const { merchantId, serviceStatus } = validated;

      let profile = await this.MerchantSpecialWithdrawalProfileModel.findOne({
        where: { merchantId, isDeleted: false },
      });

      if (!profile) {
        profile = await this.MerchantSpecialWithdrawalProfileModel.create({
          merchantId,
          serviceStatus,
        });
      } else {
        await profile.update({ serviceStatus });
      }

      // ── Push notification to merchant ──────────────────────────────────
      const notificationMap = {
        Pending: {
          title: 'Special Withdrawal Application Under Review ⏳',
          body: 'Your Special Withdrawal application is currently under review by admin.',
        },
        Active: {
          title: 'Special Withdrawal Service Activated ✅',
          body: 'Your Special Withdrawal service has been activated. You can now receive cash withdrawal requests from customers.',
        },
        Suspended: {
          title: 'Special Withdrawal Service Suspended ⚠️',
          body: 'Your Special Withdrawal service has been suspended by the admin. Please contact support for more information.',
        },
        Disabled: {
          title: 'Special Withdrawal Service Disabled 🚫',
          body: 'Your Special Withdrawal service has been disabled. You will no longer receive cash withdrawal requests.',
        },
      };

      const notif = notificationMap[serviceStatus];
      if (notif) {
        await this._swNotifyUser(merchantId, {
          title: notif.title,
          body: notif.body,
          eventType: event.SW_SERVICE_STATUS_CHANGED,
          requestId: profile.id,
          sendto: user_type.MERCHANT,
        });
      }

      return profile;
    } catch (error) {
      throw new SystemError(error.name, error.message);
    }
  }

  async handleAdminGetSWMerchants(data) {
    try {
      const {
        page = 1,
        limit = 20,
        serviceStatus,
        serviceStatusNot,
        excludePending,
        isEnabled,
      } = data;
      const offset = (page - 1) * limit;

      const where = { isDeleted: false };
      if (serviceStatus) {
        if (serviceStatus.startsWith('!')) {
          where.serviceStatus = { [Op.ne]: serviceStatus.substring(1) };
        } else {
          where.serviceStatus = serviceStatus;
        }
      }
      if (serviceStatusNot) {
        where.serviceStatus = { [Op.ne]: serviceStatusNot };
      }
      if (excludePending === 'true' || excludePending === true) {
        where.serviceStatus = { [Op.ne]: 'Pending' };
      }
      if (isEnabled !== undefined && isEnabled !== null) {
        where.isEnabled = isEnabled === 'true' || isEnabled === true;
      }

      const { count, rows } =
        await this.MerchantSpecialWithdrawalProfileModel.findAndCountAll({
          where,
          include: [
            {
              model: this.UserModel,
              as: 'Merchant',
              attributes: [
                'id',
                'firstName',
                'lastName',
                'emailAddress',
                'tel',
                'imageUrl',
                'lat',
                'lng',
                'isOnline',
                'state',
                'updatedAt',
              ],
            },
          ],
          limit: parseInt(limit),
          offset,
          order: [['createdAt', 'DESC']],
        });

      return {
        merchants: rows,
        total: count,
        page: parseInt(page),
        totalPages: Math.ceil(count / limit),
      };
    } catch (error) {
      throw new SystemError(error.name, error.message);
    }
  }

  // ─── Haversine Distance Fallback ───────────────────────────────────

  _haversineDistance(lat1, lng1, lat2, lng2) {
    const R = 6371000; // Earth's radius in meters
    const toRad = (deg) => (deg * Math.PI) / 180;

    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c; // Distance in meters
  }

  async _getDistanceBetween(merchantId, clientLat, clientLng) {
    // Get merchant coordinates from User model
    const merchant = await this.UserModel.findByPk(merchantId, {
      attributes: ['lat', 'lng'],
    });

    if (
      !merchant ||
      !merchant.lat ||
      !merchant.lng ||
      !clientLat ||
      !clientLng
    ) {
      return 0; // No distance calculable
    }

    const mLat = parseFloat(merchant.lat);
    const mLng = parseFloat(merchant.lng);
    const cLat = parseFloat(clientLat);
    const cLng = parseFloat(clientLng);

    // Avoid external routing API road-snapping drift when both users are at the same spot (< 15m)
    const directDistance = this._haversineDistance(mLat, mLng, cLat, cLng);
    if (directDistance < 15) {
      return 0;
    }

    // Try routing API first, fallback to Haversine
    try {
      await this.#waitGeoRateLimit();
      this.#lastGeoRequestTime = Date.now();

      const response = await axios.post(
        serverConfig.GEO_BASE_URL,
        {
          coordinates: [
            [mLng, mLat],
            [cLng, cLat],
          ],
        },
        {
          headers: {
            Authorization: serverConfig.GEO_API_KEY,
            'Content-Type': 'application/json',
          },
          timeout: 5000,
        }
      );

      if (
        response.data &&
        response.data.routes &&
        response.data.routes.length > 0
      ) {
        return response.data.routes[0].summary.distance; // meters
      }
    } catch (error) {
      console.warn(
        '[SpecialWithdrawal] Geo API failed, using Haversine fallback:',
        error.message
      );
    }

    // Fallback: Haversine
    return this._haversineDistance(mLat, mLng, cLat, cLng);
  }

  // ─── Cost Estimation ───────────────────────────────────────────────

  /**
   * Computes Special Withdrawal totals using overall merchantCharge as the
   * commission base and respecting chargeBearer ('Customer' | 'Merchant' | 'Both').
   */
  _computeSpecialWithdrawalPricing({
    amount,
    merchantCharge,
    transportationCharge,
    companyChargePercentage,
    chargeBearer,
  }) {
    const companyPercentage = (Number(companyChargePercentage) || 0) / 100;
    const perSideCompanyCharge = Math.round(merchantCharge * companyPercentage);

    let customerTotal;
    let merchantDeduction = 0;
    let companyCharge = 0;

    switch (chargeBearer) {
      case 'Customer':
        // Customer pays company charge on top of merchantCharge; merchant keeps full merchantCharge
        companyCharge = perSideCompanyCharge;
        customerTotal =
          amount + merchantCharge + transportationCharge + companyCharge;
        merchantDeduction = 0;
        break;
      case 'Merchant':
        // Customer does NOT pay company charge; merchant absorbs it from merchantCharge
        companyCharge = perSideCompanyCharge;
        customerTotal = amount + merchantCharge + transportationCharge;
        merchantDeduction = companyCharge;
        break;
      case 'Both':
        // Both customer and merchant pay companyCharge % of merchantCharge
        companyCharge = perSideCompanyCharge * 2;
        customerTotal =
          amount + merchantCharge + transportationCharge + perSideCompanyCharge;
        merchantDeduction = perSideCompanyCharge;
        break;
      default:
        companyCharge = perSideCompanyCharge;
        customerTotal =
          amount + merchantCharge + transportationCharge + companyCharge;
        merchantDeduction = 0;
    }

    return {
      customerTotal,
      companyCharge,
      merchantDeduction,
      merchantPayout:
        amount + merchantCharge + transportationCharge - merchantDeduction,
      platformRevenue: companyCharge,
    };
  }

  async calculateSpecialWithdrawalCosts(
    merchantId,
    denominationId,
    bundleCount,
    clientLat,
    clientLng
  ) {
    // 1. Get global settings
    const setting = await this.SettingModel.findByPk(1);
    if (!setting) throw new SystemError('SystemError', 'Settings not found');
    if (!setting.specialWithdrawalEnabled) {
      throw new BadRequestError('Special Withdrawal is currently disabled');
    }

    // 2. Get merchant profile
    const merchantProfile =
      await this.MerchantSpecialWithdrawalProfileModel.findOne({
        where: {
          merchantId,
          isDeleted: false,
        },
      });
    if (!merchantProfile) {
      throw new NotFoundError(
        'Merchant is not registered for Special Withdrawal'
      );
    }
    if (merchantProfile.serviceStatus !== 'Active') {
      throw new BadRequestError(
        `Merchant Special Withdrawal service is ${merchantProfile.serviceStatus}`
      );
    }

    /*
    if (!merchantProfile.isOnline) {
      throw new BadRequestError('Merchant is currently offline');
    }
*/

    if (!merchantProfile.isEnabled) {
      throw new BadRequestError('Merchant has not enabled Special Withdrawal');
    }

    // 3. Get denomination
    const denomination = await this.SpecialWithdrawalDenominationModel.findByPk(
      denominationId
    );
    if (!denomination || denomination.isDeleted || !denomination.isEnabled) {
      throw new NotFoundError('Selected denomination is not available');
    }

    // 4. Get merchant bundle pricing for this denomination
    const merchantChargeRecord =
      await this.MerchantDenominationChargeModel.findOne({
        where: {
          merchantId,
          denominationId,
          isDeleted: false,
        },
      });
    if (!merchantChargeRecord) {
      throw new NotFoundError(
        'Merchant has not configured a charge for this denomination'
      );
    }
    if (
      !merchantChargeRecord.amountPerBundle ||
      merchantChargeRecord.amountPerBundle <= 0
    ) {
      throw new BadRequestError(
        'Merchant has not configured amount per bundle for this denomination'
      );
    }

    const amountPerBundle = merchantChargeRecord.amountPerBundle;
    const chargePerBundle = merchantChargeRecord.charge;
    const amount = bundleCount * amountPerBundle;
    const merchantCharge = bundleCount * chargePerBundle;

    // 5. Check amount limits against computed bundle total
    if (amount < merchantProfile.minWithdrawalAmount) {
      throw new BadRequestError(
        `Minimum withdrawal amount is ₦${merchantProfile.minWithdrawalAmount}`
      );
    }
    if (amount > merchantProfile.maxWithdrawalAmount) {
      throw new BadRequestError(
        `Maximum withdrawal amount is ₦${merchantProfile.maxWithdrawalAmount}`
      );
    }

    // 6. Calculate distance & transportation cost
    const distance = await this._getDistanceBetween(
      merchantId,
      clientLat,
      clientLng
    );
    const transportationCharge = Math.round(
      distance * setting.defaultTransportationPricePerMeter
    );

    // 7. Calculate company charge & totals
    const chargeBearer = setting.specialWithdrawalChargeBearer;
    const pricing = this._computeSpecialWithdrawalPricing({
      amount,
      merchantCharge,
      transportationCharge,
      companyChargePercentage: setting.specialWithdrawalCompanyChargePercentage,
      chargeBearer,
    });

    return {
      bundleCount,
      amountPerBundle,
      chargePerBundle,
      amount,
      denomination: {
        id: denomination.id,
        value: denomination.value,
        currency: denomination.currency,
      },
      merchantCharge,
      transportationCharge,
      companyCharge: pricing.companyCharge,
      companyChargePercentage: setting.specialWithdrawalCompanyChargePercentage,
      chargeBearer,
      distance: Math.round(distance),
      totalAmount: pricing.customerTotal,
      merchantDeduction: pricing.merchantDeduction,
      merchantPayout: pricing.merchantPayout,
      platformRevenue: pricing.platformRevenue,
    };
  }

  // ─── Customer: Get Quotation ───────────────────────────────────────

  async handleGetSpecialWithdrawalQuotation(data) {
    try {
      const validated =
        await userUtil.verifyHandleGetSpecialWithdrawalQuotation.validateAsync(
          data
        );

      const { merchantId, denominationId, bundleCount, deliveryLat, deliveryLng } =
        validated;

      // Use customer coordinates from User model if not supplied
      let clientLat = deliveryLat;
      let clientLng = deliveryLng;
      if (!clientLat || !clientLng) {
        const client = await this.UserModel.findByPk(validated.userId, {
          attributes: ['lat', 'lng'],
        });
        if (client) {
          clientLat = clientLat || client.lat;
          clientLng = clientLng || client.lng;
        }
      }

      const costs = await this.calculateSpecialWithdrawalCosts(
        merchantId,
        denominationId,
        bundleCount,
        clientLat,
        clientLng
      );

      return costs;
    } catch (error) {
      if (error.name === 'NotFoundError' || error.name === 'BadRequestError') {
        throw error;
      }
      throw new SystemError(error.name, error.message);
    }
  }

  // ─── Customer: Create Request ──────────────────────────────────────

  async handleCreateSpecialWithdrawalRequest(data) {
    const sequelize = this.UserModel.sequelize;

    try {
      const validated =
        await userUtil.verifyHandleCreateSpecialWithdrawalRequest.validateAsync(
          data
        );

      const {
        userId,
        merchantId,
        denominationId,
        bundleCount,
        deliveryLat,
        deliveryLng,
        deliveryAddress,
      } = validated;

      // Use customer coordinates from User model if not supplied
      let clientLat = deliveryLat;
      let clientLng = deliveryLng;
      if (!clientLat || !clientLng) {
        const client = await this.UserModel.findByPk(userId, {
          attributes: ['lat', 'lng'],
        });
        if (client) {
          clientLat = clientLat || client.lat;
          clientLng = clientLng || client.lng;
        }
      }

      // Calculate costs
      const costs = await this.calculateSpecialWithdrawalCosts(
        merchantId,
        denominationId,
        bundleCount,
        clientLat,
        clientLng
      );
      const amount = costs.amount;

      let newRequest;
      let merchantUser;

      await sequelize.transaction(async (t) => {
        // Check client wallet balance
        const client = await this.UserModel.findByPk(userId, {
          transaction: t,
          lock: true,
        });
        if (!client) throw new NotFoundError('User not found');

        let clientWallet =
          typeof client.walletBalance === 'string'
            ? JSON.parse(client.walletBalance)
            : client.walletBalance || { current: 0, previous: 0 };

        const currentBalance = Number(clientWallet.current) || 0;
        if (currentBalance < costs.totalAmount) {
          throw new BadRequestError(
            `Insufficient balance. You need ₦${costs.totalAmount} but have ₦${currentBalance}`
          );
        }

        // Deduct from client wallet (escrow)
        const updatedWallet = {
          previous: currentBalance,
          current: currentBalance - costs.totalAmount,
        };
        await client.update(
          { walletBalance: updatedWallet },
          { transaction: t }
        );

        // Consume from active promotional credits if this special withdrawal request uses promo funds
        await this.consumePromoCreditOnSpend(
          userId,
          costs.totalAmount,
          currentBalance,
          t
        );

        // Create transaction record
        const transactionRecord = await this.TransactionModel.create(
          {
            userId,
            transactionId: authService.generateOrderId('SW_TX', 12),
            merchantId,
            amount: costs.totalAmount,
            orderAmount: amount,
            transactionType: 'order',
            paymentStatus: 'successful',
            transactionFrom: 'wallet',
            narration: `Special Withdrawal - ₦${costs.denomination.value} denomination`,
          },
          { transaction: t }
        );

        // Generate OTP for verification
        const verificationOtp = String(
          Math.floor(100000 + Math.random() * 900000)
        );

        // Generate request ID
        const requestId = authService.generateOrderId('NGSWR', 10);

        // Generate QR code hash for scan-to-complete verification (mirrors normal cash)
        const qrCodeHash = await this.getQRCodeHash(
          userId,
          merchantId,
          client.password,
          requestId
        );

        // Check merchant autoAccept
        const merchantProfile =
          await this.MerchantSpecialWithdrawalProfileModel.findOne({
            where: { merchantId, isDeleted: false },
            transaction: t,
          });

        const initialStatus =
          merchantProfile && merchantProfile.autoAccept
            ? 'accepted'
            : 'pending';

        // Create the request
        newRequest = await this.OrdersModel.create(
          {
            // ── Unified Order fields (required for Orders table compatibility) ────
            orderType: 'special',
            orderId: requestId, // map requestId -> orderId (unique)
            requestId,
            amountOrder: String(amount), // Order table expects string
            totalAmount: String(costs.totalAmount),
            orderStatus: initialStatus, // mirror status in orderStatus column
            moneyStatus: 'received', // money is in escrow
            // ── Special Withdrawal specific fields ───────────────────────────
            clientId: userId,
            merchantId,
            denominationId,
            bundleCount,
            amountPerBundle: costs.amountPerBundle,
            chargePerBundle: costs.chargePerBundle,
            amount,
            merchantCharge: costs.merchantCharge,
            transportationCharge: costs.transportationCharge,
            companyCharge: costs.companyCharge,
            chargeBearer: costs.chargeBearer,
            deliveryLat: clientLat,
            deliveryLng: clientLng,
            deliveryAddress: deliveryAddress || null,
            distance: costs.distance,
            orderStatus: initialStatus,
            paymentStatus: 'paid',
            verificationOtp,
            qrCodeHash,
            transactionId: transactionRecord.id,
          },
          { transaction: t }
        );

        merchantUser = await this.UserModel.findByPk(merchantId, {
          transaction: t,
        });
      });

      // Send push notification to merchant (outside transaction)
      if (merchantUser && merchantUser.fcmToken) {
        try {
          const clientUser = await this.UserModel.findByPk(validated.userId, {
            attributes: ['firstName', 'lastName'],
          });
          await this.sendToDevice(
            merchantUser.fcmToken,
            {
              title: 'New Special Withdrawal Request 💵',
              body: `${clientUser?.firstName || 'A customer'
                } requests ₦${amount} in ₦${costs.denomination.value} notes.`,
            },
            {
              type: event.SW_NEW_REQUEST,
              requestId: String(newRequest.id),
              userId: merchantUser.id,
              sendto: user_type.MERCHANT,
            }
          );
        } catch (notifyErr) {
          console.warn(
            '[SW] Push notification to merchant failed:',
            notifyErr.message
          );
        }
      }

      return {
        request: newRequest,
        costs,
        verificationOtp: newRequest.verificationOtp,
      };
    } catch (error) {
      if (
        error.name === 'NotFoundError' ||
        error.name === 'BadRequestError' ||
        error.name === 'ConflictError'
      ) {
        throw error;
      }
      throw new SystemError(error.name, error.message);
    }
  }

  // ─── Request Actions State Machine ─────────────────────────────────

  async handleSpecialWithdrawalRequestAction(data) {
    const sequelize = this.UserModel.sequelize;

    try {
      const validated =
        await userUtil.verifyHandleSpecialWithdrawalRequestAction.validateAsync(
          data
        );

      const { userId, requestId, action, otp, hash, reason } = validated;

      const request = await this.OrdersModel.findByPk(requestId);
      if (!request || request.isDeleted) {
        throw new NotFoundError('Request not found');
      }

      const ALLOWED_TRANSITIONS = {
        accept: { from: ['pending'], by: 'merchant' },
        reject: { from: ['pending'], by: 'merchant' },
        cancel: { from: ['pending', 'accepted'], by: 'client' },
        complete: { from: ['accepted'], by: 'merchant' },
      };

      const rule = ALLOWED_TRANSITIONS[action];
      if (!rule) throw new BadRequestError('Invalid action');

      // Check authorization
      if (rule.by === 'merchant' && request.merchantId !== userId) {
        throw new BadRequestError(
          'Only the assigned merchant can perform this action'
        );
      }
      if (rule.by === 'client' && request.clientId !== userId) {
        throw new BadRequestError(
          'Only the requesting customer can perform this action'
        );
      }

      // Check valid status transition
      if (!rule.from.includes(request.orderStatus)) {
        throw new BadRequestError(
          `Cannot ${action} a request with status "${request.orderStatus}"`
        );
      }

      let result;

      switch (action) {
        case 'accept':
          await request.update({ orderStatus: 'accepted' });
          // Notify client
          await this._swNotifyUser(request.clientId, {
            title: 'Request Accepted ✅',
            body: 'Your Special Withdrawal request has been accepted. The merchant is preparing your cash.',
            eventType: event.SW_REQUEST_ACCEPTED,
            requestId: request.id,
            sendto: user_type.CLIENT,
          });
          result = { orderStatus: 'accepted' };
          break;

        case 'reject':
          await this._swRefundClient(request, sequelize, reason, 'rejected');
          await this._swNotifyUser(request.clientId, {
            title: 'Request Rejected ❌',
            body: `Your Special Withdrawal request was rejected.${reason ? ' Reason: ' + reason : ''
              } Your money has been refunded to your wallet.`,
            eventType: event.SW_REQUEST_REJECTED,
            requestId: request.id,
            sendto: user_type.CLIENT,
          });
          result = { orderStatus: 'rejected' };
          break;

        case 'cancel':
          await this._swRefundClient(request, sequelize, reason, 'cancelled');
          await this._swNotifyUser(request.merchantId, {
            title: 'Request Cancelled ❌',
            body: 'The customer has cancelled their Special Withdrawal request.',
            eventType: event.SW_REQUEST_CANCELLED,
            requestId: request.id,
            sendto: user_type.MERCHANT,
          });
          result = { orderStatus: 'cancelled' };
          break;

        case 'complete': {
          // Must provide QR hash (primary) or OTP (fallback)
          if (!otp && !hash) {
            throw new BadRequestError(
              'Verification required: scan QR code or provide OTP to complete'
            );
          }

          if (hash) {
            // ── QR code scan path — mirrors normal cash /verifyCompleteOrder ──
            const client = await this.UserModel.findByPk(request.clientId, {
              attributes: ['id', 'password'],
            });
            if (!client) throw new NotFoundError('Client not found');

            // Recompute the raw hash input from DB fields (not from client input)
            const rawHashInput = this.rawOrderHash(
              request.clientId,
              request.merchantId,
              client.password,
              request.requestId
            );
            const isValidHash = await bcrypt.compare(rawHashInput, hash);
            if (!isValidHash) {
              throw new BadRequestError(
                'Invalid QR code. Ask the customer to display their QR code again.'
              );
            }
          } else {
            // ── OTP fallback ──────────────────────────────────────────
            if (otp !== request.verificationOtp) {
              throw new BadRequestError('Invalid verification OTP');
            }
          }

          await this._swSettleFunds(request, sequelize);

          await this._swNotifyUser(request.clientId, {
            title: 'Withdrawal Complete ✅💰',
            body: 'Your Special Withdrawal is complete. You have received your cash!',
            eventType: event.SW_REQUEST_COMPLETED,
            requestId: request.id,
            sendto: user_type.CLIENT,
          });
          await this._swNotifyUser(request.merchantId, {
            title: 'Transaction Settled ✅💰',
            body: `Special Withdrawal completed. ₦${request.merchantCharge + request.transportationCharge
              } has been credited to your wallet.`,
            eventType: event.SW_REQUEST_COMPLETED,
            requestId: request.id,
            sendto: user_type.MERCHANT,
          });
          result = { orderStatus: 'completed' };
          break;
        }
      }

      return result;
    } catch (error) {
      if (
        error.name === 'NotFoundError' ||
        error.name === 'BadRequestError' ||
        error.name === 'ConflictError'
      ) {
        throw error;
      }
      throw new SystemError(error.name, error.message);
    }
  }

  // ─── SW: Refund Client (cancel/reject) ─────────────────────────────

  async _swRefundClient(
    request,
    sequelize,
    reason,
    targetStatus = 'cancelled'
  ) {
    await sequelize.transaction(async (t) => {
      // ── Atomic guard: only one concurrent request can refund ──────────────
      // If two requests arrive simultaneously, only ONE gets affectedRows = 1.
      const [affectedRows] = await this.OrdersModel.update(
        {
          orderStatus: targetStatus,
          moneyStatus: 'refund',
          paymentStatus: 'refunded',
          cancelledAt: new Date(),
          reason: reason || null,
        },
        {
          where: {
            id: request.id,
            orderType: 'special',
            orderStatus: ['pending', 'accepted'], // only if still active
            paymentStatus: { [Op.ne]: 'refunded' }, // not already refunded
          },
          transaction: t,
        }
      );

      if (affectedRows === 0) {
        throw new ConflictError(
          'Request has already been cancelled or refunded.'
        );
      }

      // ── Refund client wallet ────────────────────────────────────────────
      const client = await this.UserModel.findByPk(request.clientId, {
        transaction: t,
        lock: true,
      });
      if (!client) throw new NotFoundError('Client not found');

      const wallet =
        typeof client.walletBalance === 'string'
          ? JSON.parse(client.walletBalance)
          : client.walletBalance || { current: 0, previous: 0 };

      const currentBalance = Number(wallet.current) || 0;
      const refundAmount = Number(request.totalAmount) || 0;
      await client.update(
        {
          walletBalance: {
            previous: currentBalance,
            current: currentBalance + refundAmount,
          },
        },
        { transaction: t }
      );

      // ── Reverse the original debit transaction record ─────────────────
      if (request.transactionId) {
        await this.TransactionModel.update(
          {
            paymentStatus: 'reversed',
            isReversed: true,
            declinedAt: new Date(),
          },
          { where: { id: request.transactionId }, transaction: t }
        );
      }
    });
  }

  // ─── SW: Settle Funds (completion) ─────────────────────────────────

  async _swSettleFunds(request, sequelize) {
    await sequelize.transaction(async (t) => {
      const setting = await this.SettingModel.findByPk(1, { transaction: t });
      if (!setting) throw new SystemError('SystemError', 'Settings not found');

      const chargeBearer = request.chargeBearer;
      let merchantPayout = request.amount + request.merchantCharge + request.transportationCharge;
      let platformRevenue = request.companyCharge;

      /*
      if (chargeBearer === 'Merchant') {
        // Merchant absorbs company charge from their earnings
        merchantPayout =
          (request.amount + request.merchantCharge + request.transportationCharge)  - request.companyCharge;
        platformRevenue = request.companyCharge;
      } else if (chargeBearer === 'Both') {
        // Merchant also contributes their share
        merchantPayout =
          (request.amount + request.merchantCharge + request.transportationCharge )- request.companyCharge;
        platformRevenue = request.companyCharge;
      }else{
              merchantPayout =
          (request.amount + request.merchantCharge + request.transportationCharge )- request.companyCharge;
        platformRevenue = request.companyCharge;
      }*/
      // chargeBearer === 'Customer': merchant gets full charge, platform gets customer-paid fee



      // Respect chargeBearer: Customer pays companyCharge on top, Merchant absorbs it, Both split
      merchantPayout =
        Number(request.totalAmount) - Number(request.companyCharge);
      platformRevenue = Number(request.companyCharge);
      // Credit merchant wallet
      const merchant = await this.UserModel.findByPk(request.merchantId, {
        transaction: t,
        lock: true,
      });
      if (!merchant) throw new NotFoundError('Merchant not found');

      let merchantWallet =
        typeof merchant.walletBalance === 'string'
          ? JSON.parse(merchant.walletBalance)
          : merchant.walletBalance || { current: 0, previous: 0 };

      const merchantCurrentBalance = Number(merchantWallet.current) || 0;
      const updatedMerchantWallet = {
        previous: merchantCurrentBalance,
        current: merchantCurrentBalance + merchantPayout,
      };
      await merchant.update(
        { walletBalance: updatedMerchantWallet },
        { transaction: t }
      );

      // Credit platform (admin/setting) wallet
      let settingWallet =
        typeof setting.walletBalance === 'string'
          ? JSON.parse(setting.walletBalance)
          : setting.walletBalance || { current: 0, previous: 0 };

      const settingCurrentBalance = Number(settingWallet.current) || 0;
      const updatedSettingWallet = {
        previous: settingCurrentBalance,
        current: settingCurrentBalance + platformRevenue,
      };
      await setting.update(
        { walletBalance: updatedSettingWallet },
        { transaction: t }
      );

      // ── Atomic guard: prevents double-settlement on concurrent complete calls ──
      const [completedRows] = await this.OrdersModel.update(
        {
          orderStatus: 'completed',
          moneyStatus: 'paid',
          completedAt: new Date(),
        },
        {
          where: {
            id: request.id,
            orderType: 'special',
            orderStatus: 'inProgress', // must still be accepted
          },
          transaction: t,
        }
      );
      if (completedRows === 0) {
        throw new ConflictError(
          'Request has already been completed, cancelled, or refunded.'
        );
      }
    });
  }

  // ─── SW: Notify User Helper ────────────────────────────────────────

  async _swNotifyUser(userId, { title, body, eventType, requestId, sendto }) {
    try {
      const user = await this.UserModel.findByPk(userId, {
        attributes: ['id', 'fcmToken'],
      });
      if (user && user.fcmToken) {
        await this.sendToDevice(
          user.fcmToken,
          { title, body },
          {
            type: eventType,
            requestId: String(requestId),
            userId: user.id,
            sendto,
          }
        );
      }
    } catch (error) {
      console.warn('[SW] Push notification failed:', error.message);
    }
  }

  // ─── Get Requests (Client / Merchant / Admin) ──────────────────────

  async handleGetSpecialWithdrawalRequests(data) {
    try {
      const validated =
        await userUtil.verifyHandleGetSpecialWithdrawalRequests.validateAsync(
          data
        );

      const { userId, role, status, page, limit, startDate, endDate } =
        validated;
      const offset = (page - 1) * limit;

      const where = { isDeleted: false, orderType: 'special' };

      if (role === 'client') {
        where.clientId = userId;
      } else if (role === 'merchant') {
        where.merchantId = userId;
      }
      // admin sees all

      if (status) where.orderStatus = status;

      if (startDate || endDate) {
        where.createdAt = {};
        if (startDate) where.createdAt[Op.gte] = new Date(startDate);
        if (endDate) where.createdAt[Op.lte] = new Date(endDate);
      }

      const { count, rows } = await this.OrdersModel.findAndCountAll({
        where,
        include: [
          {
            model: this.UserModel,
            as: 'Client',
            attributes: [
              'id',
              'firstName',
              'lastName',
              'imageUrl',
              'emailAddress',
              'tel',
            ],
          },
          {
            model: this.UserModel,
            as: 'RequestMerchant',
            attributes: [
              'id',
              'firstName',
              'lastName',
              'imageUrl',
              'emailAddress',
              'tel',
            ],
          },
          {
            model: this.SpecialWithdrawalDenominationModel,
            as: 'RequestDenomination',
            attributes: ['id', 'value', 'currency'],
          },
        ],
        limit: parseInt(limit),
        offset,
        order: [['createdAt', 'DESC']],
      });

      return {
        requests: rows,
        total: count,
        page: parseInt(page),
        totalPages: Math.ceil(count / limit),
      };
    } catch (error) {
      throw new SystemError(error.name, error.message);
    }
  }

  // ─── Get Request Details ───────────────────────────────────────────

  async handleGetSpecialWithdrawalRequestDetails(data) {
    try {
      const { userId, requestId } = data;

      const request = await this.OrdersModel.findByPk(requestId, {
        include: [
          {
            model: this.UserModel,
            as: 'Client',
            attributes: [
              'id',
              'firstName',
              'lastName',
              'imageUrl',
              'emailAddress',
              'tel',
              'lat',
              'lng',
            ],
          },
          {
            model: this.UserModel,
            as: 'RequestMerchant',
            attributes: [
              'id',
              'firstName',
              'lastName',
              'imageUrl',
              'emailAddress',
              'tel',
              'lat',
              'lng',
            ],
          },
          {
            model: this.SpecialWithdrawalDenominationModel,
            as: 'RequestDenomination',
            attributes: ['id', 'value', 'currency'],
          },
          {
            model: this.TransactionModel,
            as: 'RequestTransaction',
            attributes: [
              'id',
              'transactionId',
              'amount',
              'paymentStatus',
              'createdAt',
            ],
          },
        ],
      });

      if (!request || request.isDeleted) {
        throw new NotFoundError('Request not found');
      }

      return request;
    } catch (error) {
      if (error.name === 'NotFoundError') throw error;
      throw new SystemError(error.name, error.message);
    }
  }

  // ─── Merchant: Get Earnings ────────────────────────────────────────

  async handleGetMerchantSWEarnings(data) {
    try {
      const { userId } = data;

      const completedRequests = await this.OrdersModel.findAll({
        where: {
          merchantId: userId,
          orderStatus: 'completed',
          orderType: 'special',
          isDeleted: false,
        },
        include: [
          {
            model: this.SpecialWithdrawalDenominationModel,
            as: 'RequestDenomination',
            attributes: ['id', 'value', 'currency'],
          },
        ],
        order: [['completedAt', 'DESC']],
      });

      let totalEarned = 0;
      let totalCompanyDeductions = 0;
      let totalTransactions = completedRequests.length;

      for (const req of completedRequests) {
        let payout = req.amount + req.merchantCharge;
        let deduction = 0;
        if (req.chargeBearer === 'Merchant' || req.chargeBearer === 'Both') {
          deduction = req.companyCharge;
          payout -= deduction;
        }
        totalEarned += payout;
        totalCompanyDeductions += deduction;
      }

      return {
        totalEarned,
        totalCompanyDeductions,
        totalTransactions,
        transactions: completedRequests,
      };
    } catch (error) {
      throw new SystemError(error.name, error.message);
    }
  }

  // ─── Admin: Analytics ──────────────────────────────────────────────

  async handleGetSWAnalytics() {
    try {
      const allRequests = await this.OrdersModel.findAll({
        where: { isDeleted: false, orderType: 'special' },
        include: [
          {
            model: this.SpecialWithdrawalDenominationModel,
            as: 'RequestDenomination',
            attributes: ['id', 'value', 'currency'],
          },
        ],
      });

      const totalRequests = allRequests.length;
      const completed = allRequests.filter(
        (r) => r.orderStatus === 'completed'
      );
      const cancelled = allRequests.filter(
        (r) => r.orderStatus === 'cancelled'
      );
      const rejected = allRequests.filter((r) => r.orderStatus === 'rejected');

      let totalVolume = 0;
      let totalCompanyRevenue = 0;
      const denominationCounts = {};
      const merchantPerformance = {};

      for (const req of completed) {
        totalVolume += req.totalAmount;

        // Platform revenue
        if (req.chargeBearer === 'Both') {
          totalCompanyRevenue += req.companyCharge * 2;
        } else {
          totalCompanyRevenue += req.companyCharge;
        }

        // Denomination counts
        const denomValue = req.RequestDenomination?.value || 'unknown';
        denominationCounts[denomValue] =
          (denominationCounts[denomValue] || 0) + 1;

        // Merchant performance
        merchantPerformance[req.merchantId] =
          (merchantPerformance[req.merchantId] || 0) + 1;
      }

      // Sort denominations by frequency
      const topDenominations = Object.entries(denominationCounts)
        .sort(([, a], [, b]) => b - a)
        .map(([value, count]) => ({ denomination: value, count }));

      // Sort merchants by completed transactions
      const topMerchantIds = Object.entries(merchantPerformance)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 10);

      const topMerchants = [];
      for (const [merchantId, count] of topMerchantIds) {
        const user = await this.UserModel.findByPk(merchantId, {
          attributes: ['id', 'firstName', 'lastName', 'imageUrl'],
        });
        topMerchants.push({
          merchant: user,
          completedTransactions: count,
        });
      }

      return {
        totalRequests,
        totalCompleted: completed.length,
        totalCancelled: cancelled.length,
        totalRejected: rejected.length,
        totalTransactionVolume: totalVolume,
        totalCompanyRevenue,
        topDenominations,
        topMerchants,
      };
    } catch (error) {
      throw new SystemError(error.name, error.message);
    }
  }

  // ─── Seed Default Denominations ────────────────────────────────────

  async seedDefaultDenominations() {
    try {
      const existing = await this.SpecialWithdrawalDenominationModel.count({
        where: { isDeleted: false },
      });

      if (existing > 0) return; // Already seeded

      const defaultDenominations = [
        { value: 5, currency: 'NGN' },
        { value: 10, currency: 'NGN' },
        { value: 20, currency: 'NGN' },
        { value: 50, currency: 'NGN' },
        { value: 100, currency: 'NGN' },
        { value: 200, currency: 'NGN' },
        { value: 500, currency: 'NGN' },
        { value: 1000, currency: 'NGN' },
      ];

      await this.SpecialWithdrawalDenominationModel.bulkCreate(
        defaultDenominations
      );
      console.log(
        '[SpecialWithdrawal] Default Nigerian denominations seeded successfully'
      );
    } catch (error) {
      console.error(
        '[SpecialWithdrawal] Error seeding denominations:',
        error.message
      );
    }
  }

  async handleDiscoverSpecialWithdrawalMerchants(data) {
    const validated =
      await userUtil.verifyHandleDiscoverSpecialWithdrawalMerchants.validateAsync(
        data
      );

    const {
      userId,
      bundleCount = 1,
      denominationId,
      denominationValue,
      deliveryLat,
      deliveryLng,
    } = validated;

    // 1. Get global settings
    const setting = await this.SettingModel.findByPk(1);
    if (!setting) throw new SystemError('SystemError', 'Settings not found');
    if (!setting.specialWithdrawalEnabled) {
      throw new BadRequestError('Special Withdrawal is currently disabled');
    }
    try {
      // 2. Resolve Denomination
      let denomination;
      if (denominationId) {
        denomination = await this.SpecialWithdrawalDenominationModel.findByPk(
          denominationId
        );
      } else if (denominationValue) {
        denomination = await this.SpecialWithdrawalDenominationModel.findOne({
          where: {
            value: Number(denominationValue),
            isDeleted: false,
            isEnabled: true,
          },
        });
      }
      console.log('Resolved denomination:', denomination);
      if (!denomination || denomination.isDeleted || !denomination.isEnabled) {
        throw new NotFoundError('Selected denomination is not available');
      }

      // 3. Resolve customer coordinates (fallback to DB)
      let clientLat = deliveryLat;
      let clientLng = deliveryLng;
      if (!clientLat || !clientLng) {
        const client = await this.UserModel.findByPk(userId, {
          attributes: ['lat', 'lng'],
        });
        if (client) {
          clientLat = clientLat || client.lat;
          clientLng = clientLng || client.lng;
        }
      }

      if (!clientLat || !clientLng) {
        throw new BadRequestError(
          'Customer location coordinates are required for discovery'
        );
      }

      // 4. Retrieve qualifying merchants
      const merchants = await this.UserModel.findAll({
        where: {
          merchantActivated: true,
          disableAccount: false,
          isEmailValid: true,
          isDeleted: false,
        },
        include: [
          {
            model: this.MerchantSpecialWithdrawalProfileModel,
            as: 'SpecialWithdrawalProfile',
            where: {
              isEnabled: true,
              //isOnline: true,
              serviceStatus: 'Active',
              isDeleted: false,
            },
            required: true,
          },
          {
            model: this.MerchantDenominationChargeModel,
            as: 'DenominationCharges',
            where: {
              denominationId: denomination.id,
              isDeleted: false,
              amountPerBundle: { [Op.gt]: 0 },
            },
            required: true,
          },
          {
            model: this.MerchantProfileModel,
            as: 'MerchantProfile',
            attributes: ['displayName', 'imageUrl'],
            required: false, // don't drop merchants who somehow lack a MerchantProfile row
          },
        ],
        attributes: ['id', 'firstName', 'lastName', 'lat', 'lng', 'state'],
      });

      if (merchants.length === 0) {
        return [];
      }

      const merchantIds = merchants.map((m) => m.id);

      // 5. Query completed/cancelled/rejected requests and orders for these merchants
      const swRequests = await this.OrdersModel.findAll({
        where: {
          merchantId: merchantIds,
          isDeleted: false,
          orderType: 'special',
        },
        attributes: ['merchantId', 'orderStatus', 'createdAt', 'completedAt'],
      });

      const standardOrders = await this.OrdersModel.findAll({
        where: {
          merchantId: merchantIds,
          isDeleted: false,
          orderType: 'normal',
        },
        attributes: ['merchantId', 'orderStatus', 'startTime', 'endTime'],
      });

      // 6. Compute counts for active orders to determine "availability" and statistics for sorting
      const activeOrdersCountMap = {};
      const statsMap = {};

      for (const id of merchantIds) {
        activeOrdersCountMap[id] = 0;
        statsMap[id] = {
          total: 0,
          completed: 0,
          totalDuration: 0,
          completedDurationCount: 0,
        };
      }

      for (const req of swRequests) {
        if (['pending', 'accepted'].includes(req.orderStatus)) {
          activeOrdersCountMap[req.merchantId] =
            (activeOrdersCountMap[req.merchantId] || 0) + 1;
        }
        if (['completed', 'cancelled', 'rejected'].includes(req.orderStatus)) {
          statsMap[req.merchantId].total++;
        }
        if (req.orderStatus === 'completed') {
          statsMap[req.merchantId].completed++;
          if (req.completedAt && req.createdAt) {
            const duration =
              (new Date(req.completedAt) - new Date(req.createdAt)) / 1000;
            if (duration > 0) {
              statsMap[req.merchantId].totalDuration += duration;
              statsMap[req.merchantId].completedDurationCount++;
            }
          }
        }
      }

      for (const order of standardOrders) {
        if (['pending', 'inProgress'].includes(order.orderStatus)) {
          activeOrdersCountMap[order.merchantId] =
            (activeOrdersCountMap[order.merchantId] || 0) + 1;
        }
        if (
          ['completed', 'cancelled', 'rejected'].includes(order.orderStatus)
        ) {
          statsMap[order.merchantId].total++;
        }
        if (order.orderStatus === 'completed') {
          statsMap[order.merchantId].completed++;
          if (order.endTime && order.startTime) {
            const duration =
              (new Date(order.endTime) - new Date(order.startTime)) / 1000;
            if (duration > 0) {
              statsMap[order.merchantId].totalDuration += duration;
              statsMap[order.merchantId].completedDurationCount++;
            }
          }
        }
      }

      // 7. Calculate details for each merchant card
      const qualifiedMerchants = await Promise.all(
        merchants.map(async (m) => {
          const profile = m.SpecialWithdrawalProfile;
          const chargeRecord = m.DenominationCharges[0];
          const amountPerBundle = chargeRecord.amountPerBundle;
          const chargePerBundle = chargeRecord.charge;
          const amount = bundleCount * amountPerBundle;
          const merchantCharge = bundleCount * chargePerBundle;
          const merchantProfile = m.MerchantProfile;

          // Resolve missing/Unknown state on-the-fly and cache on User
          let merchantState =
            m.state && m.state !== 'Unknown' ? m.state : null;
          if (!merchantState && m.lat && m.lng) {
            const geocoded = await this.getLocationName(m.lat, m.lng);
            if (geocoded) {
              merchantState = geocoded;
              m.update({ state: geocoded }).catch(() => { });
            }
          }

          // Proximity (straight-line distance, in meters)
          const rawDistance = this._haversineDistance(
            Number(clientLat),
            Number(clientLng),
            Number(m.lat),
            Number(m.lng)
          );
          const distance = rawDistance < 15 ? 0 : rawDistance;

          // Transportation fee
          const transportationCharge = Math.round(
            distance * setting.defaultTransportationPricePerMeter
          );

          // Company charge calculation (based on overall merchantCharge)
          const chargeBearer = setting.specialWithdrawalChargeBearer;
          const pricing = this._computeSpecialWithdrawalPricing({
            amount,
            merchantCharge,
            transportationCharge,
            companyChargePercentage:
              setting.specialWithdrawalCompanyChargePercentage,
            chargeBearer,
          });
          const companyTotalCharge = pricing.companyCharge;
          const totalAmount = pricing.customerTotal;

          // Availability status
          const maxOrders = setting.maxOrderPerMerchant || 5;
          const activeCount = activeOrdersCountMap[m.id] || 0;
          const availability = activeCount >= maxOrders ? 'Busy' : 'Available';

          // Stats for sorting
          const stats = statsMap[m.id];
          const successRate =
            stats.total > 0 ? stats.completed / stats.total : 1.0;
          const avgCompletionTime =
            stats.completedDurationCount > 0
              ? stats.totalDuration / stats.completedDurationCount
              : 900; // default 15 minutes in seconds//

          const displayName =
            merchantProfile?.displayName || `${m.firstName} ${m.lastName}`;
          return {
            id: m.id,
            displayName,
            state: merchantState,
            firstName: m.firstName,
            lastName: m.lastName,
            distanceMeters: Math.round(distance), // raw distance in meters
            rating: parseFloat(profile?.rating || 5.0),
            bundleCount,
            amountPerBundle,
            chargePerBundle,
            serviceCharge: merchantCharge,
            transportationFee: transportationCharge,
            totalAmountPayable: totalAmount,
            estimatedDeliveryTime: this.getEstimatedDeliveryTimeByFoot(
              distance / 1000 // convert meters → km for the walking-speed calculation
            ),
            amount,
            availability,
            successRate,
            avgCompletionTime,
            companyTotalCharge,
            chargeBearer,
          };
        })
      );

      // 8. Multi-level Sort matching the priority:
      // 1. Distance (closest first)
      // 2. Availability (Available first, Busy second)
      // 3. Rating (highest first)
      // 4. Lowest service charge (lowest first)
      // 5. Fastest average completion time (lowest first)
      // 6. Highest successful transaction rate (highest first)
      const sortedMerchants = qualifiedMerchants.sort((a, b) => {
        if (a.distanceMeters !== b.distanceMeters) {
          return a.distanceMeters - b.distanceMeters;
        }

        const availabilityOrder = { Available: 0, Busy: 1 };
        const availA = availabilityOrder[a.availability] ?? 2;
        const availB = availabilityOrder[b.availability] ?? 2;
        if (availA !== availB) {
          return availA - availB;
        }

        if (a.rating !== b.rating) {
          return b.rating - a.rating;
        }

        if (a.serviceCharge !== b.serviceCharge) {
          return a.serviceCharge - b.serviceCharge;
        }

        if (a.avgCompletionTime !== b.avgCompletionTime) {
          return a.avgCompletionTime - b.avgCompletionTime;
        }

        if (a.successRate !== b.successRate) {
          return b.successRate - a.successRate;
        }

        return 0;
      });

      // Format response cards
      return sortedMerchants.map((m) => ({
        merchantId: m.id,
        displayName: m.displayName,
        distanceMeters: m.distanceMeters, // raw distance in metres
        distanceFormatted:
          m.distanceMeters >= 1000
            ? `${(m.distanceMeters / 1000).toFixed(2)} km`
            : `${m.distanceMeters} m`,
        rating: m.rating,
        denominationId: denomination.id,
        selectedDenomination: denomination.value,
        bundleCount: m.bundleCount,
        amountPerBundle: m.amountPerBundle,
        chargePerBundle: m.chargePerBundle,
        merchantServiceCharge: m.serviceCharge,
        estimatedTransportationFee: m.transportationFee,
        estimatedTotalPayableAmount: m.totalAmountPayable,
        estimatedDeliveryTime: m.estimatedDeliveryTime,
        availability: m.availability,
        amount: m.amount,
        companyTotalCharge: m.companyTotalCharge,
        chargeBearer: m.chargeBearer,
        state: m.state || null,
      }));
    } catch (error) {
      if (error.name === 'NotFoundError' || error.name === 'BadRequestError') {
        throw error;
      }
      throw new SystemError(error.name, error.message);
    }
  }

  async checkStaleSpecialWithdrawals() {
    return; // Disabled by user request (requests should not automatically timeout)
  }

  async syncUserStates() {
    try {
      // Find up to 5 users that have coordinates but no state cached
      const users = await this.UserModel.findAll({
        where: {
          lat: { [Op.ne]: null },
          lng: { [Op.ne]: null },
          state: null,
          isDeleted: false,
        },
        limit: 5,
      });

      if (users.length === 0) return;

      console.log(`[Cron] Found ${users.length} users needing geocoding...`);

      for (const user of users) {
        try {
          const stateName = await this.getLocationName(user.lat, user.lng);
          if (stateName) {
            await user.update({ state: stateName });
            console.log(
              `[Cron] Geocoded user ID ${user.id} to state: ${stateName}`
            );
          } else {
            // Keep it from retrying indefinitely on every run if Nominatim didn't find anything
            await user.update({ state: 'Unknown' });
            console.log(
              `[Cron] Geocoding user ID ${user.id} returned no state. Set to 'Unknown'.`
            );
          }
        } catch (err) {
          console.error(
            `[Cron] Geocoding failed for user ID ${user.id}:`,
            err.message
          );
        }
      }
    } catch (error) {
      console.error(
        '[Cron] Error running state synchronization:',
        error.message
      );
    }
  }

  /**
   * Fetch all users with unverified emails (isEmailValid: false)
   */
  async handleGetUnverifiedEmailUsers(data = {}) {
    try {
      const page = parseInt(data.page, 10) || 1;
      const limit = parseInt(data.limit, 10) || 20;
      const offset = (page - 1) * limit;
      const search = data.search || '';

      const whereClause = {
        isEmailValid: false,
        isDeleted: false,
      };

      if (search) {
        whereClause[Op.or] = [
          { emailAddress: { [Op.like]: `%${search}%` } },
          { firstName: { [Op.like]: `%${search}%` } },
          { lastName: { [Op.like]: `%${search}%` } },
          { tel: { [Op.like]: `%${search}%` } },
        ];
      }

      const { count, rows } = await this.UserModel.findAndCountAll({
        where: whereClause,
        attributes: [
          'id',
          'firstName',
          'lastName',
          'emailAddress',
          'tel',
          'telCode',
          'isEmailValid',
          'isTelValid',
          'role',
          'disableAccount',
          'createdAt',
          'updatedAt',
        ],
        order: [['createdAt', 'DESC']],
        limit,
        offset,
      });

      return {
        totalUsers: count,
        page,
        limit,
        totalPages: Math.ceil(count / limit),
        users: rows,
      };
    } catch (error) {
      console.error('Error fetching unverified email users:', error);
      throw new SystemError(error.name, error.parent);
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  // ░░░ PROMOTIONAL / EXPIRING CREDIT (48-HOUR WALLET CREDIT) ░░░░░░░░
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Expire any active promotional credits whose expiration time has passed
   * and automatically deduct the remaining unspent promo amount from user's wallet.
   */
  async expirePromoCreditsForUser(userId, externalTransaction = null) {
    try {
      const now = new Date();
      const expiredCredits = await this.UserPromoCreditModel.findAll({
        where: {
          userId,
          status: 'active',
          expiresAt: { [Op.lte]: now },
          remainingAmount: { [Op.gt]: 0 },
          isDeleted: false,
        },
        ...(externalTransaction ? { transaction: externalTransaction } : {}),
      });

      if (!expiredCredits || expiredCredits.length === 0) return 0;

      const runWithTransaction = async (t) => {
        let totalDeducted = 0;
        const user = await this.UserModel.findByPk(userId, {
          transaction: t,
          lock: true,
        });
        if (!user) return 0;

        let wallet =
          typeof user.walletBalance === 'string'
            ? JSON.parse(user.walletBalance)
            : user.walletBalance || { previous: 0, current: 0 };
        let currentBal = parseFloat(wallet.current ?? 0);

        for (const credit of expiredCredits) {
          const toDeduct = Math.min(
            currentBal,
            parseFloat(credit.remainingAmount)
          );
          if (toDeduct > 0) {
            currentBal -= toDeduct;
            totalDeducted += toDeduct;
          }

          await credit.update(
            {
              status: 'expired',
              expiredAt: now,
              remainingAmount: 0,
            },
            { transaction: t }
          );

          if (toDeduct > 0) {
            await this.TransactionModel.create(
              {
                userId,
                transactionId: authService.generateOrderId('EXP_CR', 10),
                amount: toDeduct,
                transactionType: 'withdrawal',
                paymentStatus: 'successful',
                transactionFrom: 'wallet',
                narration: `Promotional credit of ₦${credit.amount} expired after ${credit.durationHours} hours`,
              },
              { transaction: t }
            );
          }
        }

        if (totalDeducted > 0) {
          await user.update(
            {
              walletBalance: {
                previous: parseFloat(wallet.current ?? 0),
                current: Math.max(0, currentBal),
              },
            },
            { transaction: t }
          );
        }

        return totalDeducted;
      };

      if (externalTransaction) {
        return await runWithTransaction(externalTransaction);
      } else {
        return await this.UserModel.sequelize.transaction(runWithTransaction);
      }
    } catch (err) {
      console.error(`[expirePromoCreditsForUser] Error for user ${userId}:`, err);
      return 0;
    }
  }

  /**
   * Periodic sweep to expire all stale promotional credits across all users
   */
  async expireAllStalePromoCredits() {
    try {
      const now = new Date();
      const staleCredits = await this.UserPromoCreditModel.findAll({
        attributes: ['userId'],
        where: {
          status: 'active',
          expiresAt: { [Op.lte]: now },
          remainingAmount: { [Op.gt]: 0 },
          isDeleted: false,
        },
        group: ['userId'],
      });

      for (const record of staleCredits) {
        await this.expirePromoCreditsForUser(record.userId);
      }
    } catch (err) {
      console.error('[expireAllStalePromoCredits] Background sweep error:', err);
    }
  }

  /**
   * Get user wallet summary with breakdown of total balance,
   * allowed withdrawable amount, and active promotional credit.
   */
  async getUserPromoSummary(userId, t = null) {
    await this.expirePromoCreditsForUser(userId, t);

    const user = await this.UserModel.findByPk(userId, {
      ...(t ? { transaction: t } : {}),
    });
    if (!user) return null;

    let wallet =
      typeof user.walletBalance === 'string'
        ? JSON.parse(user.walletBalance)
        : user.walletBalance || { previous: 0, current: 0 };
    const totalBalance = parseFloat(wallet.current ?? 0);

    const activeCredits = await this.UserPromoCreditModel.findAll({
      where: {
        userId,
        status: 'active',
        expiresAt: { [Op.gt]: new Date() },
        remainingAmount: { [Op.gt]: 0 },
        isDeleted: false,
      },
      order: [['expiresAt', 'ASC']],
      ...(t ? { transaction: t } : {}),
    });

    const activePromoBalance = activeCredits.reduce(
      (acc, cur) => acc + parseFloat(cur.remainingAmount),
      0
    );

    const withdrawableBalance = Math.max(0, totalBalance - activePromoBalance);

    return {
      totalBalance,
      withdrawableBalance,
      allowedToWithdraw: withdrawableBalance,
      activePromoBalance,
      hasActivePromo: activePromoBalance > 0,
      activeCredits,
    };
  }

  /**
   * Consume active promotional credit when user spends funds on ANY order ('normal' or 'special').
   * If amount spent exceeds funded balance, the excess is deducted from active promotional credits.
   */
  async consumePromoCreditOnSpend(
    userId,
    amountSpent,
    currentBalanceBeforeSpend,
    t
  ) {
    try {
      const activePromoCredits = await this.UserPromoCreditModel.findAll({
        where: {
          userId,
          status: 'active',
          expiresAt: { [Op.gt]: new Date() },
          remainingAmount: { [Op.gt]: 0 },
          isDeleted: false,
        },
        order: [['expiresAt', 'ASC']],
        transaction: t,
        lock: true,
      });

      if (!activePromoCredits || activePromoCredits.length === 0) return 0;

      const totalPromoRemaining = activePromoCredits.reduce(
        (acc, cur) => acc + parseFloat(cur.remainingAmount),
        0
      );
      const fundedBal = Math.max(
        0,
        currentBalanceBeforeSpend - totalPromoRemaining
      );
      let promoToConsume = Math.max(0, amountSpent - fundedBal);

      let totalConsumed = 0;
      if (promoToConsume > 0) {
        for (const pc of activePromoCredits) {
          const avail = parseFloat(pc.remainingAmount);
          const deduct = Math.min(avail, promoToConsume);
          const newRem = avail - deduct;
          await pc.update(
            {
              remainingAmount: Math.max(0, newRem),
              status: newRem <= 0 ? 'used' : 'active',
            },
            { transaction: t }
          );
          totalConsumed += deduct;
          promoToConsume -= deduct;
          if (promoToConsume <= 0) break;
        }
      }

      return totalConsumed;
    } catch (err) {
      console.error(
        `[consumePromoCreditOnSpend] Error consuming promo credit for user ${userId}:`,
        err
      );
      return 0;
    }
  }

  /**
   * Admin endpoint: Credit user with promotional/special funds.
   * Funds increase user's total wallet balance and automatically expire after durationHours (default: 48h).
   * This money cannot be directly withdrawn to a bank account; it can only be spent on normal orders or special withdrawal requests.
   */
  async handleCreditUser(data) {
    const validated = await userUtil.verifyHandleCreditUser.validateAsync(data);
    const { userId, emailAddress, amount, durationHours = 48, narration } =
      validated;

    let targetUser;
    if (userId) {
      targetUser = await this.UserModel.findByPk(userId);
    } else if (emailAddress) {
      targetUser = await this.UserModel.findOne({ where: { emailAddress } });
    }

    if (!targetUser) throw new NotFoundError('User not found');

    const sequelize = this.UserModel.sequelize;

    return await sequelize.transaction(async (t) => {
      // 1. Clean up any stale expired credits first
      await this.expirePromoCreditsForUser(targetUser.id, t);

      // 2. Lock and refresh user
      const user = await this.UserModel.findByPk(targetUser.id, {
        transaction: t,
        lock: true,
      });

      let wallet =
        typeof user.walletBalance === 'string'
          ? JSON.parse(user.walletBalance)
          : user.walletBalance || { previous: 0, current: 0 };
      const currentBal = parseFloat(wallet.current ?? 0);
      const newBal = currentBal + parseFloat(amount);

      const updatedWallet = {
        previous: currentBal,
        current: newBal,
      };

      await user.update({ walletBalance: updatedWallet }, { transaction: t });

      const expiresAt = new Date(Date.now() + durationHours * 60 * 60 * 1000);

      const promoCredit = await this.UserPromoCreditModel.create(
        {
          userId: user.id,
          amount: parseFloat(amount),
          remainingAmount: parseFloat(amount),
          durationHours,
          expiresAt,
          status: 'active',
          narration:
            narration || `Promotional credit (valid for ${durationHours} hours)`,
          adminId: data.adminId || null,
        },
        { transaction: t }
      );

      const transactionId = authService.generateOrderId('PROMO_CR', 10);
      await this.TransactionModel.create(
        {
          userId: user.id,
          transactionId,
          amount: parseFloat(amount),
          transactionType: 'fundwallet',
          paymentStatus: 'successful',
          transactionFrom: 'external',
          narration:
            narration ||
            `Admin Promotional Credit (Valid for ${durationHours} hours)`,
        },
        { transaction: t }
      );

      const promoSummary = await this.getUserPromoSummary(user.id, t);

      return {
        creditId: promoCredit.id,
        userId: user.id,
        emailAddress: user.emailAddress,
        fullName: `${user.firstName} ${user.lastName}`,
        creditedAmount: parseFloat(amount),
        durationHours,
        expiresAt,
        totalBalance: newBal,
        withdrawableBalance: promoSummary.withdrawableBalance,
        allowedToWithdraw: promoSummary.allowedToWithdraw,
        promoBalance: promoSummary.activePromoBalance,
        narration: promoCredit.narration,
        message: `Successfully credited ₦${amount} to user wallet. Expires in ${durationHours} hours. This credit can be spent on normal orders or special withdrawal requests (direct bank withdrawal is not permitted).`,
      };
    });
  }

  /**
   * Admin endpoint: Remove / Revoke added promotional money from user's wallet.
   */
  async handleRemoveCredit(data) {
    const validated = await userUtil.verifyHandleRemoveCredit.validateAsync(
      data
    );
    const { userId, emailAddress, creditId, amount, reason } = validated;

    let targetUser;
    if (userId) {
      targetUser = await this.UserModel.findByPk(userId);
    } else if (emailAddress) {
      targetUser = await this.UserModel.findOne({ where: { emailAddress } });
    }

    if (!targetUser) throw new NotFoundError('User not found');

    const sequelize = this.UserModel.sequelize;

    return await sequelize.transaction(async (t) => {
      // 1. Clean up expired first
      await this.expirePromoCreditsForUser(targetUser.id, t);

      // 2. Lock and refresh user
      const user = await this.UserModel.findByPk(targetUser.id, {
        transaction: t,
        lock: true,
      });

      const query = {
        userId: user.id,
        status: 'active',
        remainingAmount: { [Op.gt]: 0 },
        isDeleted: false,
      };
      if (creditId) query.id = creditId;

      const activeCredits = await this.UserPromoCreditModel.findAll({
        where: query,
        order: [['expiresAt', 'ASC']],
        transaction: t,
        lock: true,
      });

      if (!activeCredits || activeCredits.length === 0) {
        throw new BadRequestError(
          'No active promotional credit found for this user'
        );
      }

      let wallet =
        typeof user.walletBalance === 'string'
          ? JSON.parse(user.walletBalance)
          : user.walletBalance || { previous: 0, current: 0 };
      let currentBal = parseFloat(wallet.current ?? 0);

      let targetDeduct = amount ? parseFloat(amount) : null;
      let totalDeducted = 0;

      for (const credit of activeCredits) {
        const availableInCredit = parseFloat(credit.remainingAmount);
        let deductFromThis = availableInCredit;
        if (targetDeduct !== null) {
          deductFromThis = Math.min(availableInCredit, targetDeduct);
        }

        const actualDeduct = Math.min(currentBal, deductFromThis);
        currentBal = Math.max(0, currentBal - actualDeduct);
        totalDeducted += actualDeduct;

        const newRemaining = availableInCredit - deductFromThis;
        await credit.update(
          {
            remainingAmount: Math.max(0, newRemaining),
            status: newRemaining <= 0 ? 'revoked' : 'active',
            revokedAt: newRemaining <= 0 ? new Date() : null,
          },
          { transaction: t }
        );

        if (targetDeduct !== null) {
          targetDeduct -= deductFromThis;
          if (targetDeduct <= 0) break;
        }
      }

      await user.update(
        {
          walletBalance: {
            previous: parseFloat(wallet.current ?? 0),
            current: currentBal,
          },
        },
        { transaction: t }
      );

      const transactionId = authService.generateOrderId('PROMO_REV', 10);
      await this.TransactionModel.create(
        {
          userId: user.id,
          transactionId,
          amount: totalDeducted,
          transactionType: 'withdrawal',
          paymentStatus: 'successful',
          transactionFrom: 'wallet',
          narration: reason || 'Admin Revoked Promotional Credit',
        },
        { transaction: t }
      );

      const promoSummary = await this.getUserPromoSummary(user.id, t);

      return {
        userId: user.id,
        emailAddress: user.emailAddress,
        fullName: `${user.firstName} ${user.lastName}`,
        totalDeducted,
        newTotalBalance: currentBal,
        withdrawableBalance: promoSummary.withdrawableBalance,
        allowedToWithdraw: promoSummary.allowedToWithdraw,
        remainingPromoBalance: promoSummary.activePromoBalance,
        message: `Successfully removed ₦${totalDeducted} promotional credit from user wallet.`,
      };
    });
  }

  /**
   * Admin endpoint: Get promotional credit history / active credits list
   */
  async handleGetPromoCredits(data) {
    const validated = await userUtil.verifyHandleGetPromoCredits.validateAsync(
      data
    );
    const { userId, status, page = 1, limit = 20 } = validated;
    const offset = (page - 1) * limit;

    const where = { isDeleted: false };
    if (userId) {
      where.userId = userId;
      await this.expirePromoCreditsForUser(userId);
    }
    if (status && status !== 'all') {
      where.status = status;
    }

    const { count, rows } = await this.UserPromoCreditModel.findAndCountAll({
      where,
      limit,
      offset,
      order: [['createdAt', 'DESC']],
      include: [
        {
          model: this.UserModel,
          as: 'User',
          attributes: [
            'id',
            'firstName',
            'lastName',
            'emailAddress',
            'walletBalance',
          ],
        },
      ],
    });

    return {
      total: count,
      page,
      limit,
      totalPages: Math.ceil(count / limit),
      promoCredits: rows,
    };
  }

  /**
   * Helper endpoint: Get withdrawable balance details for a user
   */
  async handleGetUserWithdrawableBalance(data) {
    const userId = data.userId;
    if (!userId) throw new BadRequestError('User ID is required');

    const promoSummary = await this.getUserPromoSummary(userId);
    if (!promoSummary) throw new NotFoundError('User not found');

    return promoSummary;
  }
}

/**const merchantads = [
    { amount: 1000, charge: 100 },
    { amount: 5000, charge: 300 },
    { amount: 7000, charge: 500 },
]; */
/*
const test = new UserService();
test.writeToDirect();*/

export default new UserService();
