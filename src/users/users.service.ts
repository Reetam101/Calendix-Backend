import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Role } from '../common/enums/role.enum';
import { User, UserDocument } from './schemas/user.schema';
import { type AuthUser } from 'src/common/interfaces/auth-user.interface';

@Injectable()
export class UsersService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
  ) {}

  create(data: {
    email: string;
    password: string;
    role?: Role;
    displayName?: string;
  }) {
    return this.userModel.create({
      email: data.email,
      password: data.password,
      role: data.role ?? Role.User,
      displayName: data.displayName ?? data.email,
    });
  }

  findByEmail(email: string) {
    return this.userModel.findOne({ email: email.toLowerCase() });
  }

  findById(id: string) {
    return this.userModel.findById(id);
  }

  async listDirectory(currentUser: AuthUser) {
    const users = await this.userModel
      .find(
        { _id: { $ne: currentUser.userId } },
        { _id: 1, email: 1, displayName: 1, role: 1 },
      )
      .sort({ displayName: 1, email: 1 })
      .lean();

    return users.map((user) => ({
      id: (user._id as Types.ObjectId).toString(),
      email: user.email,
      displayName: user.displayName || user.email,
      role: user.role,
    }));
  }
}
